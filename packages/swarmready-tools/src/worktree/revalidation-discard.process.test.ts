import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync, withTestGit } from "../test/worktree-process.ts";
import { adminAdmissionKey, createLinuxAdmissionProvider, pathAdmissionKey } from "./admission.ts";
import { executeManualEvidenceDiscard } from "./discard.ts";
import type { Forge } from "./forge.ts";
import { utf8PathBytes } from "./journal.ts";
import { parseMounts } from "./mounts.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";
import { captureCheckoutPins } from "./recovery.ts";
import { revalidateCandidates } from "./revalidation.ts";

const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function agedTree(rootPath: string, ms = Date.now() - 48 * 3600 * 1000) {
  const at = new Date(ms);
  const st = lstatSync(rootPath);
  if (st.isDirectory()) {
    for (const name of readdirSync(rootPath)) agedTree(join(rootPath, name), ms);
  }
  utimesSync(rootPath, at, at);
}

function makeFixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "s4-step5-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const lockDir = join(root, "locks");
  const journalDir = join(root, "journal");
  const quarantineDir = join(root, "quarantine");
  mkdirSync(repo);
  mkdirSync(lockDir, { mode: 0o700 });
  mkdirSync(journalDir, { mode: 0o700 });
  mkdirSync(quarantineDir, { mode: 0o700 });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: baseEnv, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "file.txt"), "base\n");
  writeFileSync(join(repo, ".gitignore"), "artifacts/\n");
  git(repo, "add", "file.txt", ".gitignore");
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
  return { root, repo, common, head, lockDir, journalDir, quarantineDir, git };
}

function makeForge(head: string, now: number, observedAt: number): Forge {
  return {
    repository: "owner/repo",
    maxAgeMs: 60_000,
    now: () => now,
    lookup: (branch) => ({
      complete: true,
      observedAt,
      expiresAt: now + 60_000,
      upstream: "present",
      pulls: [
        {
          number: 7,
          repository: "owner/repo",
          branch,
          state: "merged",
          head,
          labels: [],
          labelsComplete: true,
        },
      ],
    }),
  };
}

void test("Step 5: revalidation enforces releasedAt freshness (F4), captures O9 peer .git baseline, and catches target/.git/admin swap as checkout-changed", async (t) => {
  const { root, repo, common, head, git } = makeFixture(t);
  const wt = join(root, "wt-reval");
  const peer = join(root, "wt-peer");
  git(repo, "worktree", "add", "-b", "reval-b", wt);
  git(repo, "worktree", "add", "-b", "peer-b", peer);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  agedTree(wt);
  agedTree(admin);

  const pinned = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pinned.ok, true);
  const pinsByTarget = new Map([[wt, pinned.pins]]);

  const releasedAt = Date.now() - 5000;
  const cleanProc = () => ({ paths: [], complete: true, partial: false });

  // 1. Fresh post-release observation -> pass + peerGitBaseline populated (O9)
  const okRes = await withTestGit(() =>
    revalidateCandidates({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      releasedAt,
      now: () => releasedAt + 1000,
      forge: makeForge(head, releasedAt + 1000, releasedAt + 500),
      processes: cleanProc,
      expectedPinsByTarget: pinsByTarget,
    }),
  );
  const row = okRes.candidates.find((c) => c.target === wt);
  assert.equal(row?.decision.verdict, "pass");
  assert.ok(okRes.peerGitBaseline !== undefined);
  assert.equal(okRes.peerGitBaseline.rawPaths.length, 3);
  assert.ok(okRes.peerGitBaseline.entries.some((e) => e.status === "file"));

  // 2. Pre-release forge snapshot (observedAt < releasedAt, F4) -> Keep
  const staleRes = await withTestGit(() =>
    revalidateCandidates({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      releasedAt,
      now: () => releasedAt + 1000,
      forge: makeForge(head, releasedAt + 1000, releasedAt - 1),
      processes: cleanProc,
      expectedPinsByTarget: pinsByTarget,
    }),
  );
  const staleRow = staleRes.candidates.find((c) => c.target === wt);
  assert.ok(staleRow !== undefined);
  assert.equal(staleRow.decision.verdict, "keep");
  assert.equal(staleRow.decision.reason, "unknown-pr");

  // 3. Replace .git file inode between Step 3 and Step 5 -> checkout-changed -> L
  const gitFile = join(wt, ".git");
  const gitContent = readFileSync(gitFile);
  const tmpGit = join(wt, ".git.replacement");
  writeFileSync(tmpGit, gitContent);
  renameSync(tmpGit, gitFile);
  agedTree(wt);

  const swappedRes = await withTestGit(() =>
    revalidateCandidates({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      releasedAt,
      now: () => releasedAt + 1000,
      forge: makeForge(head, releasedAt + 1000, releasedAt + 500),
      processes: cleanProc,
      expectedPinsByTarget: pinsByTarget,
    }),
  );
  const swappedRow = swappedRes.candidates.find((c) => c.target === wt);
  assert.ok(swappedRow !== undefined);
  assert.equal(swappedRow.decision.verdict, "keep");
  assert.equal(swappedRow.decision.reason, "checkout-changed");
  assert.ok(swappedRow.decision.next.includes("worktree list --porcelain"));
  assert.ok(common.length > 0);
});

void test("Step 5 sidebar: WL-evidence-discard enforces pure-Node /proc/self/fd anchoring, O7 process check, digest mismatch restore, and EEXIST recovery", async (t) => {
  const { root, repo, common, lockDir, journalDir, quarantineDir, git } = makeFixture(t);
  const wt = join(root, "wt-discard");
  git(repo, "worktree", "add", "-b", "discard-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  mkdirSync(join(wt, "artifacts"), { recursive: true });
  const evFile = join(wt, "artifacts", "trace.bin");
  const payload = Buffer.from("evidence-bytes-v1\n");
  writeFileSync(evFile, payload);
  const sha = createHash("sha256").update(payload).digest("hex");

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

  const procMountClean = createLinuxProcessMountProvider({
    processSource: () => ({
      paths: [],
      complete: true,
      partial: false,
      match: () => ({ active: false, exposed: false }),
    }),
  });

  // 1. Reject automatic or bulk invocation -> discard-rejected -> E
  const autoRej = await executeManualEvidenceDiscard({
    common,
    target: wt,
    admin,
    pins: pinned.pins,
    relPath: "artifacts/trace.bin",
    expectedSha256: sha,
    mode: "auto",
    admission,
    hold,
    processMount: procMountClean,
    quarantineDir,
    journalDir,
    exportCommand: "E",
    recoveryCommand: "H",
    retryCommand: "R",
  });
  assert.equal(autoRej.ok, false);
  assert.equal(autoRej.reason, "discard-rejected");
  assert.equal(autoRej.next, "E");
  assert.equal(existsSync(evFile), true);

  // 2. O7: active process blocks discard before touching file
  const procMountBusy = createLinuxProcessMountProvider({
    processSource: () => ({
      paths: [wt],
      complete: true,
      partial: false,
      match: () => ({ active: true, exposed: false }),
    }),
  });
  const busyRes = await executeManualEvidenceDiscard({
    common,
    target: wt,
    admin,
    pins: pinned.pins,
    relPath: "artifacts/trace.bin",
    expectedSha256: sha,
    mode: "explicit",
    admission,
    hold,
    processMount: procMountBusy,
    quarantineDir,
    journalDir,
    exportCommand: "E",
    recoveryCommand: "H",
    retryCommand: "R",
  });
  assert.equal(busyRes.ok, false);
  assert.equal(busyRes.reason, "checkout-process");
  assert.equal(existsSync(evFile), true);

  // 3. Reject non-procfs /proc/self/fd -> discard-rejected -> E
  const fakeProcMount = createLinuxProcessMountProvider({
    readMountinfo: () =>
      "10 1 8:1 / / rw - ext4 /dev/sda1 rw\n20 10 0:99 / /proc rw - tmpfs tmpfs rw\n",
    processSource: () => ({
      paths: [],
      complete: true,
      partial: false,
      match: () => ({ active: false, exposed: false }),
    }),
  });
  const nonProcRes = await executeManualEvidenceDiscard({
    common,
    target: wt,
    admin,
    pins: pinned.pins,
    relPath: "artifacts/trace.bin",
    expectedSha256: sha,
    mode: "explicit",
    admission,
    hold,
    processMount: fakeProcMount,
    quarantineDir,
    journalDir,
    exportCommand: "E",
    recoveryCommand: "H",
    retryCommand: "R",
  });
  assert.equal(nonProcRes.ok, false);
  assert.equal(nonProcRes.reason, "discard-rejected");
  assert.equal(existsSync(evFile), true);

  // 4. Reject symlink path component (ELOOP) -> discard-rejected -> E
  symlinkSync(join(wt, "artifacts"), join(wt, "link-art"));
  const symRes = await executeManualEvidenceDiscard({
    common,
    target: wt,
    admin,
    pins: pinned.pins,
    relPath: "link-art/trace.bin",
    expectedSha256: sha,
    mode: "explicit",
    admission,
    hold,
    processMount: procMountClean,
    quarantineDir,
    journalDir,
    exportCommand: "E",
    recoveryCommand: "H",
    retryCommand: "R",
  });
  assert.equal(symRes.ok, false);
  assert.equal(symRes.reason, "discard-rejected");
  assert.equal(existsSync(evFile), true);
  rmSync(join(wt, "link-art"));

  // 5. Digest mismatch restores original via anchored linkSync+unlinkSync (never renameSync)
  const mismatchRes = await executeManualEvidenceDiscard({
    common,
    target: wt,
    admin,
    pins: pinned.pins,
    relPath: "artifacts/trace.bin",
    expectedSha256: "f".repeat(64),
    mode: "explicit",
    admission,
    hold,
    processMount: procMountClean,
    quarantineDir,
    journalDir,
    exportCommand: "E",
    recoveryCommand: "H",
    retryCommand: "R",
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.reason, "discard-rejected");
  assert.deepEqual(readFileSync(evFile), payload);

  // 6. Digest mismatch with occupied original (EEXIST on restore) -> discard-recovery-required -> H, preserving BOTH files!
  const occupiedRes = await executeManualEvidenceDiscard({
    common,
    target: wt,
    admin,
    pins: pinned.pins,
    relPath: "artifacts/trace.bin",
    expectedSha256: "e".repeat(64),
    mode: "explicit",
    admission,
    hold,
    processMount: procMountClean,
    quarantineDir,
    journalDir,
    exportCommand: "E",
    recoveryCommand: "H",
    retryCommand: "R",
    beforeRestore: () => {
      writeFileSync(evFile, "new-concurrent-file\n");
    },
  });
  assert.equal(occupiedRes.ok, false);
  assert.equal(occupiedRes.reason, "discard-recovery-required");
  assert.equal(occupiedRes.next, "H");
  assert.ok(
    occupiedRes.quarantinePath !== undefined &&
      occupiedRes.quarantinePath !== "" &&
      existsSync(occupiedRes.quarantinePath),
  );
  assert.deepEqual(readFileSync(occupiedRes.quarantinePath), payload);
  assert.equal(readFileSync(evFile, "utf8"), "new-concurrent-file\n");

  // 7. Confirmed matching digest discards quarantined file cleanly
  const newSha = createHash("sha256").update("new-concurrent-file\n").digest("hex");
  const okDiscard = await executeManualEvidenceDiscard({
    common,
    target: wt,
    admin,
    pins: pinned.pins,
    relPath: "artifacts/trace.bin",
    expectedSha256: newSha,
    mode: "explicit",
    admission,
    hold,
    processMount: procMountClean,
    quarantineDir,
    journalDir,
    exportCommand: "E",
    recoveryCommand: "H",
    retryCommand: "R",
  });
  assert.equal(okDiscard.ok, true);
  assert.equal(okDiscard.mutated, true);
  assert.equal(existsSync(evFile), false);
  assert.ok(parseMounts("10 1 8:1 / / rw - ext4 /dev/sda1 rw\n").length === 1);
});
