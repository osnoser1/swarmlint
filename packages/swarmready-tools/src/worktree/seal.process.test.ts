import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync, withTestGit } from "../test/worktree-process.ts";
import { adminAdmissionKey, createLinuxAdmissionProvider, pathAdmissionKey } from "./admission.ts";
import { parseGitIndex } from "./git-index.ts";
import {
  dispatchRecordPath,
  readDispatchRecord,
  readTerminalRecord,
  terminalRecordPath,
  utf8PathBytes,
} from "./journal.ts";
import { isTmpPath } from "./lock-dir.ts";
import { parseMounts } from "./mounts.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";
import { buildRecoveryRecord, maxRecoveryRecordBytes } from "./recovery-record.ts";
import { captureCheckoutPins } from "./recovery.ts";
import { revalidateCandidates } from "./revalidation.ts";
import { sealCandidate } from "./seal.ts";
import { createLinuxStallWitness } from "./stall-witness.ts";

const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function nonTmpRoot(): string {
  for (const candidate of [process.env.RUNNER_TEMP, tmpdir(), "/var/tmp", homedir()]) {
    if (candidate === undefined || candidate === "") continue;
    try {
      const real = realpathSync(candidate);
      if (!isTmpPath(real)) return real;
    } catch {
      // Try next candidate.
    }
  }
  throw new Error("No writable local directory outside /tmp available for tests.");
}

function agedTree(rootPath: string, ms = Date.now() - 48 * 3600 * 1000) {
  const at = new Date(ms);
  const st = lstatSync(rootPath);
  if (st.isDirectory()) {
    for (const name of readdirSync(rootPath)) agedTree(join(rootPath, name), ms);
  }
  utimesSync(rootPath, at, at);
}

function makeFixture(t: TestContext, extraInitArgs: string[] = []) {
  const root = realpathSync(mkdtempSync(join(nonTmpRoot(), "s4-step6-")));
  t.after(() => {
    const restore = (p: string) => {
      try {
        const st = lstatSync(p);
        if (st.isDirectory()) {
          chmodSync(p, 0o700);
          for (const name of readdirSync(p)) restore(join(p, name));
        }
      } catch {
        // Ignore cleanup errors.
      }
    };
    restore(root);
    rmSync(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo");
  const lockDir = join(root, "locks");
  const journalDir = join(root, "journal");
  const configDir = join(root, "config");
  mkdirSync(repo);
  mkdirSync(lockDir, { mode: 0o700 });
  mkdirSync(journalDir, { mode: 0o700 });
  mkdirSync(configDir, { mode: 0o700 });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: baseEnv, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git(repo, "init", "-b", "main", ...extraInitArgs);
  writeFileSync(join(repo, "tracked.txt"), "hello world\n");
  writeFileSync(join(repo, ".gitignore"), ".env\ncache/\n");
  git(repo, "add", "tracked.txt", ".gitignore");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=fixture@localhost",
    "commit",
    "-m",
    "initial",
  );
  const head = git(repo, "rev-parse", "HEAD");
  const common = realpathSync(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const cfgPath = join(configDir, "worktree.json");
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: true }), {
    mode: 0o600,
  });
  const witnessDir = join(root, "witness");
  mkdirSync(witnessDir, { mode: 0o700 });
  const witness = createLinuxStallWitness({ witnessDir });
  return { root, repo, common, head, lockDir, journalDir, cfgPath, git, witness };
}

void test("Step 6.2 index parser: supports SHA-1 and SHA-256 indexes, v2/v4, and fails closed on split-index or corrupt checksum", (t) => {
  const sha1Fix = makeFixture(t);
  const idx1 = parseGitIndex(readFileSync(join(sha1Fix.common, "index")), 20);
  assert.equal(idx1.ok, true);
  assert.ok(idx1.entries.some((e) => e.path === "tracked.txt"));

  // Corrupt checksum fails closed
  const badBytes = Buffer.from(readFileSync(join(sha1Fix.common, "index")));
  const lastIdx = badBytes.length - 1;
  badBytes[lastIdx] = (badBytes[lastIdx] ?? 0) ^ 0xff;
  const corrupt = parseGitIndex(badBytes, 20);
  assert.equal(corrupt.ok, false);

  // Index v4 (prefix compression)
  sha1Fix.git(sha1Fix.repo, "update-index", "--index-version", "4");
  const idx4 = parseGitIndex(readFileSync(join(sha1Fix.common, "index")), 20);
  assert.equal(idx4.ok, true);
  assert.ok(idx4.entries.some((e) => e.path === "tracked.txt"));

  // Split-index (`link` extension) fails closed
  sha1Fix.git(sha1Fix.repo, "update-index", "--split-index");
  const split = parseGitIndex(readFileSync(join(sha1Fix.common, "index")), 20);
  assert.equal(split.ok, false);

  // SHA-256 repository index
  const sha256Fix = makeFixture(t, ["--object-format=sha256"]);
  const idx256 = parseGitIndex(readFileSync(join(sha256Fix.common, "index")), 32);
  assert.equal(idx256.ok, true);
  assert.ok(idx256.entries.some((e) => e.path === "tracked.txt"));
});

void test("Step 6: happy path seals launch payload, persists compact recovery record without secrets, and writes remove-dispatched before diff #5", async (t) => {
  const { root, repo, common, head, lockDir, journalDir, cfgPath, git, witness } = makeFixture(t);
  const wt = join(root, "wt-seal");
  const peer = join(root, "wt-peer");
  git(repo, "worktree", "add", "-b", "seal-b", wt);
  git(repo, "worktree", "add", "-b", "peer-b", peer);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  writeFileSync(join(wt, ".env"), "SECRET_TOKEN=super-secret-value-12345\n");
  mkdirSync(join(wt, "cache"), { recursive: true });
  writeFileSync(join(wt, "cache", "item.bin"), "disposable\n");
  agedTree(wt);
  agedTree(admin);

  const pinned = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pinned.ok, true);

  const admission = createLinuxAdmissionProvider({ lockDir });
  const hold = await admission.acquire(
    [pathAdmissionKey(common, wt), adminAdmissionKey(common, admin)],
    "exclusive",
    performance.now() + 2000,
  );
  assert.ok(hold);
  t.after(() => admission.release(hold));

  const releasedAt = Date.now() - 5000;
  const now = () => releasedAt + 1000;
  const baseMountinfo = [
    "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
    "20 10 0:25 / /proc rw - proc proc rw",
    "",
  ].join("\n");
  const procMount = createLinuxProcessMountProvider({
    readMountinfo: () => baseMountinfo,
    processSource: () => ({
      paths: [],
      complete: true,
      partial: false,
      match: () => ({ active: false, exposed: false }),
    }),
  });

  const step5 = await withTestGit(async () => {
    const reval = await revalidateCandidates({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      releasedAt,
      now,
      stallWitness: witness,
      ignored: {
        disposable: ["cache/*"],
        copiedConfig: [".env"],
      },
      forge: {
        repository: "owner/repo",
        maxAgeMs: 60_000,
        now,
        lookup: (b) => ({
          complete: true,
          observedAt: releasedAt + 500,
          expiresAt: releasedAt + 60_000,
          upstream: "present",
          pulls: [
            {
              number: 1,
              repository: "owner/repo",
              branch: b,
              state: "merged",
              head,
              labels: [],
              labelsComplete: true,
            },
          ],
        }),
      },
      processMount: procMount,
      processes: () => ({
        paths: [],
        complete: true,
        partial: false,
        match: () => ({ active: false, exposed: false }),
      }),
      expectedPinsByTarget: new Map([[wt, pinned.pins]]),
    });
    const cand = reval.candidates.find((c) => c.target === wt);
    assert.equal(cand?.decision.verdict, "pass");
    assert.ok(reval.peerGitBaseline);

    const sealed = await sealCandidate({
      candidateIndex: 0,
      repo,
      common,
      candidate: cand,
      pins: pinned.pins,
      baselineMountTable: parseMounts(baseMountinfo),
      processScanObservedAt: reval.processScanObservedAt,
      peerGitBaseline: reval.peerGitBaseline,
      releasedAt,
      admission,
      hold,
      processMount: procMount,
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    return sealed;
  });

  assert.equal(step5.ok, true);
  assert.ok(existsSync(step5.recoveryRecordPath));
  assert.ok(existsSync(step5.dispatchPath));
  // Checkout was NOT deleted (deletion stays unreachable in S4!)
  assert.equal(existsSync(wt), true);

  // WL-copied-ignored-config: zero secret values in Step 6.4 recovery record!
  const recRaw = readFileSync(step5.recoveryRecordPath, "utf8");
  assert.ok(!recRaw.includes("super-secret-value-12345"));
  assert.ok(recRaw.includes(head));
  assert.ok(recRaw.includes("cache/"));

  // Step 6.5 wrote remove-dispatched before diff #5
  const disp = readDispatchRecord(step5.dispatchPath);
  assert.equal(disp.status, "ok");
  assert.equal(disp.record.headOid, head);
  assert.ok(step5.payload.argv.includes("worktree"));
  assert.ok(step5.payload.argv.includes("remove"));
  assert.equal(step5.payload.lockFds.length, 2);
});

void test("Step 6: F28 diff-before-adopt, F29 diff-before-in-process-read order, F30 unrelated overlay, O3 hash-object, F5 peer .git swap, O10 16 MiB cap, and F16b diff #5 abort", async (t) => {
  const { root, repo, common, head, lockDir, journalDir, cfgPath, git, witness } = makeFixture(t);
  const wt = join(root, "wt-races");
  const peer = join(root, "wt-peer");
  git(repo, "worktree", "add", "-b", "race-b", wt);
  git(repo, "worktree", "add", "-b", "peer-race", peer);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  agedTree(wt);
  agedTree(admin);

  const pinned = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pinned.ok, true);
  const admission = createLinuxAdmissionProvider({ lockDir });
  const hold = await admission.acquire(
    [pathAdmissionKey(common, wt), adminAdmissionKey(common, admin)],
    "exclusive",
    performance.now() + 2000,
  );
  assert.ok(hold);
  t.after(() => admission.release(hold));

  const releasedAt = Date.now() - 5000;
  const now = () => releasedAt + 1000;
  const baseMountinfo = [
    "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
    "20 10 0:25 / /proc rw - proc proc rw",
    "",
  ].join("\n");

  await withTestGit(async () => {
    const getReval = () =>
      revalidateCandidates({
        repo,
        cwd: repo,
        defaultBranch: "main",
        refs: [],
        patterns: [],
        ownership: "none",
        minIdleHours: 24,
        releasedAt,
        now,
        stallWitness: witness,
        forge: {
          repository: "owner/repo",
          maxAgeMs: 60_000,
          now,
          lookup: (b) => ({
            complete: true,
            observedAt: releasedAt + 500,
            expiresAt: releasedAt + 60_000,
            upstream: "present",
            pulls: [
              {
                number: 1,
                repository: "owner/repo",
                branch: b,
                state: "merged",
                head,
                labels: [],
                labelsComplete: true,
              },
            ],
          }),
        },
        processMount: createLinuxProcessMountProvider({
          readMountinfo: () => baseMountinfo,
          processSource: () => ({
            paths: [],
            complete: true,
            partial: false,
            match: () => ({ active: false, exposed: false }),
          }),
        }),
        processes: () => ({
          paths: [],
          complete: true,
          partial: false,
          match: () => ({ active: false, exposed: false }),
        }),
        expectedPinsByTarget: new Map([[wt, pinned.pins]]),
      });

    const reval = await getReval();
    const cand = reval.candidates.find((c) => c.target === wt);
    assert.ok(cand !== undefined);
    assert.equal(cand.decision.verdict, "pass");
    assert.ok(reval.peerGitBaseline);

    // 1. F28: Step 6.0b binds onto target itself in the scan window -> caught BEFORE adopting baseline!
    let reads = 0;
    const f28Mount = createLinuxProcessMountProvider({
      readMountinfo: () => {
        reads++;
        // Read #1 (6.0a) is clean; Read #2 (6.0b scan) has a bind mount directly onto wt!
        if (reads >= 2)
          return baseMountinfo + "99 10 8:1 /other " + wt + " rw - ext4 /dev/sda1 rw\n";
        return baseMountinfo;
      },
      processSource: () => ({
        paths: [],
        complete: true,
        partial: false,
        match: () => ({ active: false, exposed: false }),
      }),
    });
    const f28Res = await sealCandidate({
      candidateIndex: 1, // triggers 6.0b per-candidate scan
      repo,
      common,
      candidate: cand,
      pins: pinned.pins,
      baselineMountTable: parseMounts(baseMountinfo),
      processScanObservedAt: reval.processScanObservedAt,
      peerGitBaseline: reval.peerGitBaseline,
      releasedAt,
      admission,
      hold,
      processMount: f28Mount,
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(f28Res.ok, false);
    assert.equal(f28Res.reason, "mount-changed");

    // 2. F29 (6.3): verify trace order places diff #3a immediately before in-process before-reads
    //    and diff #3b immediately before in-process after-reads (zero helpers between diff and read)!
    const events: string[] = [];
    const f30Mountinfo =
      baseMountinfo +
      "100 10 0:110 / /var/lib/docker/overlay2/u/merged rw - overlay overlay rw,lowerdir=/var/lib/docker/overlay2/l/A,upperdir=/var/lib/docker/overlay2/u/diff,workdir=/var/lib/docker/overlay2/u/work\n";
    const f29Mount = createLinuxProcessMountProvider({
      readMountinfo: () => f30Mountinfo, // Also proves F30 unrelated overlay does not spuriously fail!
      processSource: () => ({
        paths: [],
        complete: true,
        partial: false,
        match: () => ({ active: false, exposed: false }),
      }),
    });
    const f29Res = await sealCandidate({
      candidateIndex: 0,
      repo,
      common,
      candidate: cand,
      pins: pinned.pins,
      baselineMountTable: parseMounts(baseMountinfo),
      processScanObservedAt: reval.processScanObservedAt,
      peerGitBaseline: reval.peerGitBaseline,
      releasedAt,
      admission,
      hold,
      processMount: f29Mount,
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
      onEvent: (ev) => events.push(ev),
    });
    assert.equal(f29Res.ok, true, f29Res.ok ? "" : f29Res.reason + ":" + f29Res.detail);
    // Clean up dispatch file from f29Res before next subcase
    rmSync(f29Res.dispatchPath, { force: true });

    const idx3a = events.indexOf("diff:6.3a");
    const idxBeforeRead = events.indexOf("read:6.3-before");
    const idxRevParse = events.indexOf("helper:6.3-rev-parse");
    const idx3b = events.indexOf("diff:6.3b");
    const idxAfterRead = events.indexOf("read:6.3-after");
    assert.ok(
      idx3a >= 0 && idxBeforeRead === idx3a + 1,
      "diff 6.3a must immediately precede before-reads: " + events.join(","),
    );
    assert.ok(idxRevParse > idxBeforeRead);
    assert.ok(
      idx3b > idxRevParse && idxAfterRead === idx3b + 1,
      "diff 6.3b must immediately precede after-reads: " + events.join(","),
    );

    // 3. F16b: diff #5 fails AFTER remove-dispatched was persisted -> immediately marks record aborted!
    let readCount = 0;
    const f16bMount = createLinuxProcessMountProvider({
      readMountinfo: () => {
        readCount++;
        // Diffs 6.0a (#1), 6.2 (#2), 6.3a (#3), 6.3b (#4), 6.4 (#5) clean; diff 6.5 (#6) has nested mount!
        if (readCount >= 6)
          return baseMountinfo + "150 10 0:99 / " + wt + "/late-mnt rw - tmpfs tmpfs rw\n";
        return baseMountinfo;
      },
      processSource: () => ({
        paths: [],
        complete: true,
        partial: false,
        match: () => ({ active: false, exposed: false }),
      }),
    });
    const f16bRes = await sealCandidate({
      candidateIndex: 0,
      repo,
      common,
      candidate: cand,
      pins: pinned.pins,
      baselineMountTable: parseMounts(baseMountinfo),
      processScanObservedAt: reval.processScanObservedAt,
      peerGitBaseline: reval.peerGitBaseline,
      releasedAt,
      admission,
      hold,
      processMount: f16bMount,
      journalDir,
      userConfigPath: cfgPath,
      now,
      attemptId: "attempt-f16b",
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(f16bRes.ok, false);
    assert.equal(f16bRes.reason, "nested-mount");
    assert.equal(
      existsSync(dispatchRecordPath(journalDir, utf8PathBytes(common), utf8PathBytes(wt))),
      false,
    );
    const aborted = readTerminalRecord(
      terminalRecordPath(journalDir, utf8PathBytes(common), utf8PathBytes(wt), "aborted"),
      "aborted",
    );
    assert.equal(aborted.status, "ok");
    assert.equal(aborted.record.status, "aborted");
    assert.equal(aborted.record.attemptId, "attempt-f16b");

    // 4. Step 6.2 same-second restored-mtime tracked edit caught via nsec + O3 hash-object -> tracked-edits!
    const trackedPath = join(wt, "tracked.txt");
    const beforeStat = lstatSync(trackedPath);
    // Same byte length ("HELLO WORLD\n" vs "hello world\n"), restore exact mtime!
    writeFileSync(trackedPath, "HELLO WORLD\n");
    utimesSync(trackedPath, beforeStat.atime, beforeStat.mtime);
    const editRes = await sealCandidate({
      candidateIndex: 0,
      repo,
      common,
      candidate: cand,
      pins: pinned.pins,
      baselineMountTable: parseMounts(baseMountinfo),
      processScanObservedAt: reval.processScanObservedAt,
      peerGitBaseline: reval.peerGitBaseline,
      releasedAt,
      admission,
      hold,
      processMount: createLinuxProcessMountProvider({
        readMountinfo: () => baseMountinfo,
        processSource: () => ({ paths: [], complete: true, partial: false }),
      }),
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(editRes.ok, false);
    assert.equal(editRes.reason, "tracked-edits");
    assert.ok(editRes.next.includes("status --porcelain --untracked-files=all"));
    // Restore clean tracked.txt
    writeFileSync(trackedPath, "hello world\n");
    utimesSync(trackedPath, beforeStat.atime, beforeStat.mtime);

    // 5. F5 + O9: peer .git repointed to candidate's admin between Step 5 and Step 6.3 -> unreadable-git-identity -> L!
    const peerGit = join(peer, ".git");
    const origPeerGit = readFileSync(peerGit);
    writeFileSync(peerGit, "gitdir: " + admin + "\n");
    try {
      const f5Res = await sealCandidate({
        candidateIndex: 0,
        repo,
        common,
        candidate: cand,
        pins: pinned.pins,
        baselineMountTable: parseMounts(baseMountinfo),
        processScanObservedAt: reval.processScanObservedAt,
        peerGitBaseline: reval.peerGitBaseline,
        releasedAt,
        admission,
        hold,
        processMount: createLinuxProcessMountProvider({
          readMountinfo: () => baseMountinfo,
          processSource: () => ({ paths: [], complete: true, partial: false }),
        }),
        journalDir,
        userConfigPath: cfgPath,
        now,
        retryCommand: "R",
        recoveryCommand: "H",
        exportCommand: "E",
      });
      assert.equal(f5Res.ok, false);
      assert.equal(f5Res.reason, "unreadable-git-identity");
      assert.ok(f5Res.next.includes("worktree list --porcelain"));
    } finally {
      writeFileSync(peerGit, origPeerGit);
    }

    // 6. O10: ignored manifest exceeding 16 MiB cap returns inspection-incomplete (ignored-manifest-too-large), never record-failed!
    const hugeIgnored = Array.from({ length: 180_000 }, (_, i) => ({
      path: "dir/" + "a".repeat(80) + "/" + i + ".tmp",
      kind: "file",
      size: 1,
      classification: "disposable",
    }));
    const built = buildRecoveryRecord({
      attemptId: "attempt-o10",
      commonBytes: utf8PathBytes(common),
      canonicalTargetBytes: utf8PathBytes(wt),
      rawTargetBytes: utf8PathBytes(wt),
      canonicalAdminBytes: utf8PathBytes(admin),
      pins: pinned.pins,
      pointers: {
        gitFile: "gitdir: " + admin,
        adminGitdir: join(wt, ".git"),
        adminCommondir: "../..",
      },
      branch: "race-b",
      headOid: head,
      sparseConfig: { enabled: false, skipWorktree: [] },
      ignoredEntries: hugeIgnored,
      prunedDisposable: [],
      checkSummaries: { releasedAt, sealedAt: now() },
      maxBytes: maxRecoveryRecordBytes,
    });
    assert.equal(built.ok, false);
    assert.equal(built.reason, "inspection-incomplete");
    assert.equal(built.detail, "ignored-manifest-too-large");
  });
});

void test("Matrix (Step 6): sealCandidate fails closed on unusable journalDir, unreadable/truncated mountinfo, special mountpoints, and never touches advisory cache (O18)", async (t) => {
  const { root, repo, common, head, lockDir, journalDir, cfgPath, git, witness } = makeFixture(t);
  const wt = join(root, "wt-mat6");
  git(repo, "worktree", "add", "-b", "mat6-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  agedTree(wt);
  agedTree(admin);

  const pinned = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pinned.ok, true);

  const admission = createLinuxAdmissionProvider({ lockDir });
  const hold = await admission.acquire(
    [pathAdmissionKey(common, wt), adminAdmissionKey(common, admin)],
    "exclusive",
    performance.now() + 2000,
  );
  assert.ok(hold);
  t.after(() => admission.release(hold));

  const releasedAt = Date.now() - 1000;
  const now = () => releasedAt + 500;
  const baseMount = "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n";
  const baseTable = parseMounts(baseMount);
  const cacheFile = join(root, "advisory-cache", "advisory.json");

  await withTestGit(async () => {
    const reval = await revalidateCandidates({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      releasedAt,
      now,
      stallWitness: witness,
      forge: {
        repository: "owner/repo",
        maxAgeMs: 60_000,
        now,
        lookup: (branch) => ({
          complete: true,
          observedAt: releasedAt + 200,
          expiresAt: releasedAt + 60_000,
          upstream: "present",
          pulls: [
            {
              number: 1,
              repository: "owner/repo",
              branch,
              state: "merged",
              head,
              labels: [],
              labelsComplete: true,
            },
          ],
        }),
      },
      processes: () => ({ paths: [], complete: true, partial: false }),
      expectedPinsByTarget: new Map([[wt, pinned.pins]]),
    });
    const cand = reval.candidates.find((c) => c.target === wt);
    assert.ok(cand !== undefined && cand.decision.verdict === "pass");
    assert.ok(reval.peerGitBaseline !== undefined);

    // 1. Unusable journalDir cases -> record-failed
    const regFile = join(root, "state-file");
    writeFileSync(regFile, "not a dir\n");
    const mode000 = join(root, "state-000");
    mkdirSync(mode000, { mode: 0o000 });
    const mode0500 = join(root, "state-0500");
    mkdirSync(mode0500, { mode: 0o500 });
    const realDir = join(root, "state-real");
    mkdirSync(realDir, { mode: 0o700 });
    const symDir = join(root, "state-sym");
    symlinkSync(realDir, symDir);
    const underTmp = "/tmp/swarmready-s4-seal-tmp";
    const overlong = join(root, "a".repeat(300));

    for (const [name, dir] of [
      ["regular-file", regFile],
      ["file-ancestor", join(regFile, "child")],
      ["mode-000", mode000],
      ["mode-0500", mode0500],
      ["symlink", symDir],
      ["under-tmp", underTmp],
      ["overlong", overlong],
    ] as const) {
      const res = await sealCandidate({
        candidateIndex: 0,
        repo,
        common,
        candidate: cand,
        pins: pinned.pins,
        baselineMountTable: baseTable,
        processScanObservedAt: reval.processScanObservedAt,
        peerGitBaseline: reval.peerGitBaseline,
        releasedAt,
        admission,
        hold,
        processMount: createLinuxProcessMountProvider({
          readMountinfo: () => baseMount,
          processSource: () => ({ paths: [], complete: true, partial: false }),
        }),
        journalDir: dir,
        userConfigPath: cfgPath,
        now,
        retryCommand: "R",
        recoveryCommand: "H",
        exportCommand: "E",
      });
      assert.equal(res.ok, false, name + " must fail closed in seal");
      assert.equal(res.reason, "record-failed", name);
    }

    // 2. Unreadable / truncated mountinfo -> unknown-checkout-process
    for (const [label, reader] of [
      [
        "unreadable",
        () => {
          throw new Error("EACCES: permission denied");
        },
      ],
      ["truncated", () => "10 1 8:1 / / rw\n"],
    ] as const) {
      const mRes = await sealCandidate({
        candidateIndex: 0,
        repo,
        common,
        candidate: cand,
        pins: pinned.pins,
        baselineMountTable: baseTable,
        processScanObservedAt: reval.processScanObservedAt,
        peerGitBaseline: reval.peerGitBaseline,
        releasedAt,
        admission,
        hold,
        processMount: createLinuxProcessMountProvider({
          readMountinfo: reader,
          processSource: () => ({ paths: [], complete: true, partial: false }),
        }),
        journalDir,
        userConfigPath: cfgPath,
        now,
        retryCommand: "R",
        recoveryCommand: "H",
        exportCommand: "E",
      });
      assert.equal(mRes.ok, false, label);
      assert.equal(mRes.reason, "unknown-checkout-process", label);
    }

    // 3. Nested mountpoint with spaces, newline, non-UTF-8 bytes -> nested-mount with escaped next
    const nestedMountinfo =
      baseMount + `95 10 0:99 / ${wt}/dir\\040space\\012line\\377 rw - tmpfs tmpfs rw\n`;
    const nRes = await sealCandidate({
      candidateIndex: 0,
      repo,
      common,
      candidate: cand,
      pins: pinned.pins,
      baselineMountTable: baseTable,
      processScanObservedAt: reval.processScanObservedAt,
      peerGitBaseline: reval.peerGitBaseline,
      releasedAt,
      admission,
      hold,
      processMount: createLinuxProcessMountProvider({
        readMountinfo: () => nestedMountinfo,
        processSource: () => ({ paths: [], complete: true, partial: false }),
      }),
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(nRes.ok, false);
    assert.equal(nRes.reason, "nested-mount");
    assert.ok(!nRes.next.includes("\n") && !nRes.next.includes("\uFFFD"));

    // 4. Clean seal succeeds and never creates advisory cache (O18)
    const cleanSeal = await sealCandidate({
      candidateIndex: 0,
      repo,
      common,
      candidate: cand,
      pins: pinned.pins,
      baselineMountTable: baseTable,
      processScanObservedAt: reval.processScanObservedAt,
      peerGitBaseline: reval.peerGitBaseline,
      releasedAt,
      admission,
      hold,
      processMount: createLinuxProcessMountProvider({
        readMountinfo: () => baseMount,
        processSource: () => ({ paths: [], complete: true, partial: false }),
      }),
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(cleanSeal.ok, true);
    assert.equal(existsSync(cacheFile), false);
  });
});
