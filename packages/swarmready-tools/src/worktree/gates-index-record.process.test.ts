import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { childProcess, execFileSync, withTestGit } from "../test/worktree-process.ts";
import { evaluateEligibility } from "./eligibility.ts";
import type { Forge } from "./forge.ts";
import { checkRemovabilityRoot } from "./gates/tree-walk.ts";
import { gitBlobHash, parseGitIndex } from "./git-index.ts";
import { inventory } from "./inventory.ts";
import { utf8PathBytes } from "./journal.ts";
import { isTmpPath } from "./lock-dir.ts";
import { parseMounts } from "./mounts.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";
import {
  buildRecoveryRecord,
  isValidAttemptId,
  persistRecoveryRecord,
  readRecoveryRecord,
  readRecoveryRecordForAttempt,
  recoveryRecordPath,
  validateRecoveryRecord,
} from "./recovery-record.ts";
import { captureCheckoutPins } from "./recovery.ts";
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

function makeFixture(t: TestContext, prefix = "gates-rec-") {
  const root = realpathSync(mkdtempSync(join(nonTmpRoot(), prefix)));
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
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: baseEnv, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "tracked.txt"), "base\n");
  git(repo, "add", "tracked.txt");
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
  const witnessDir = join(root, "witness");
  mkdirSync(witnessDir, { mode: 0o700 });
  const witness = createLinuxStallWitness({ witnessDir });
  return { root, repo, common, head, git, witness };
}

function mergedForge(
  head: string,
  overrides?: {
    labels?: string[];
    labelsComplete?: boolean;
    observedAt?: number;
    now?: number;
  },
): Forge {
  const now = overrides?.now ?? 1_700_000_000_000;
  const observedAt = overrides?.observedAt ?? now - 1000;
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
          number: 1,
          repository: "owner/repo",
          branch,
          state: "merged",
          head,
          labels: overrides?.labels ?? [],
          labelsComplete: overrides?.labelsComplete ?? true,
        },
      ],
    }),
  };
}

const cleanProc = () => ({ paths: [], complete: true, partial: false });

void test("F15 Gate 64: tree-walk reports unremovable-entry for 0555 dir, non-writable parent, and ro superblock (agreement in inventory), while 0000 stays inspection-incomplete", async (t) => {
  const { root, repo, head, git, witness } = makeFixture(t);
  const parentBox = join(root, "parent-box");
  mkdirSync(parentBox, { mode: 0o700 });
  const wt = join(parentBox, "wt-f15");
  git(repo, "worktree", "add", "-b", "f15", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const sub = join(wt, "sub");
  mkdirSync(sub);
  writeFileSync(join(sub, "a.txt"), "x\n");
  git(wt, "add", "sub/a.txt");
  git(wt, "-c", "user.name=Test", "-c", "user.email=fixture@localhost", "commit", "-m", "sub");
  const newHead = git(wt, "rev-parse", "HEAD");
  agedTree(wt);
  agedTree(admin);

  // 1. 0o555 subdir -> unremovable-entry in both evaluateEligibility and inventory (WL-gate-agreement)
  chmodSync(sub, 0o555);
  try {
    const res = await withTestGit(() =>
      evaluateEligibility({
        repo,
        cwd: repo,
        defaultBranch: "main",
        refs: [],
        patterns: [],
        ownership: "none",
        minIdleHours: 24,
        forge: mergedForge(newHead),
        stallWitness: witness,
        processes: cleanProc,
      }),
    );
    const row = res.candidates.find((c) => c.target === wt);
    assert.ok(row !== undefined && row.decision.verdict === "keep");
    assert.equal(row.decision.reason, "unremovable-entry");
    assert.ok(row.decision.next.includes("chmod -R u+rwX"));

    const invRows = await inventory({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(newHead),
      processes: cleanProc,
    });
    const invRow = invRows.find((r) => r.path === wt);
    assert.equal(invRow?.reason, "unremovable-entry");
  } finally {
    chmodSync(sub, 0o755);
  }

  // 2. Non-writable parent directory (0o500) -> unremovable-entry
  chmodSync(parentBox, 0o500);
  try {
    const resParent = await withTestGit(() =>
      evaluateEligibility({
        repo,
        cwd: repo,
        defaultBranch: "main",
        refs: [],
        patterns: [],
        ownership: "none",
        minIdleHours: 24,
        forge: mergedForge(newHead),
        stallWitness: witness,
        processes: cleanProc,
      }),
    );
    const rowParent = resParent.candidates.find((c) => c.target === wt);
    assert.ok(rowParent !== undefined && rowParent.decision.verdict === "keep");
    assert.equal(rowParent.decision.reason, "unremovable-entry");
  } finally {
    chmodSync(parentBox, 0o700);
  }

  // 3. 0o000 subdir -> inspection-incomplete (existing WL-incomplete-tree-inspection contract)
  chmodSync(sub, 0o000);
  try {
    const res = await withTestGit(() =>
      evaluateEligibility({
        repo,
        cwd: repo,
        defaultBranch: "main",
        refs: [],
        patterns: [],
        ownership: "none",
        minIdleHours: 24,
        forge: mergedForge(newHead),
        stallWitness: witness,
        processes: cleanProc,
      }),
    );
    const row = res.candidates.find((c) => c.target === wt);
    assert.ok(row !== undefined && row.decision.verdict === "keep");
    assert.equal(row.decision.reason, "inspection-incomplete");
  } finally {
    chmodSync(sub, 0o755);
  }

  // 4. Read-only superblock mount -> unremovable-entry
  const roSuperblock = parseMounts(
    "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 ro,errors=remount-ro\n",
  );
  const resRo = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(newHead),
      stallWitness: witness,
      processes: cleanProc,
      mountTable: roSuperblock,
    }),
  );
  const rowRo = resRo.candidates.find((c) => c.target === wt);
  assert.ok(rowRo !== undefined && rowRo.decision.verdict === "keep");
  assert.equal(rowRo.decision.reason, "unremovable-entry");
  assert.notEqual(head, newHead);
});

void test("B4 & F4 Gate 200: automatic opt-out labels and switch take precedence over unknown-pr, and F4 rejects pre-release forge", async (t) => {
  const { root, repo, head, git, witness } = makeFixture(t);
  const wt = join(root, "wt-auto");
  git(repo, "worktree", "add", "-b", "auto-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  agedTree(wt);
  agedTree(admin);

  const baseOpts = () => ({
    repo,
    cwd: repo,
    defaultBranch: "main",
    refs: [] as string[],
    patterns: [] as string[],
    ownership: "none",
    minIdleHours: 24,
    stallWitness: witness,
    processes: cleanProc,
    automatic: true,
    optOutLabels: ["keep-worktree"],
  });

  const offRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      autoRetireEnabled: false,
      forge: mergedForge(head),
    }),
  );
  const offCand = offRes.candidates.find((c) => c.target === wt);
  assert.ok(offCand !== undefined && offCand.decision.verdict === "keep");
  assert.equal(offCand.decision.reason, "automatic-retirement-opt-out");

  const labelRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      autoRetireEnabled: true,
      forge: mergedForge(head, { labels: ["Keep-Worktree"] }),
    }),
  );
  const labelCand = labelRes.candidates.find((c) => c.target === wt);
  assert.ok(labelCand !== undefined && labelCand.decision.verdict === "keep");
  assert.equal(labelCand.decision.reason, "automatic-retirement-opt-out");

  const incompleteLabelsRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      autoRetireEnabled: true,
      forge: mergedForge(head, { labelsComplete: false }),
    }),
  );
  const incCand = incompleteLabelsRes.candidates.find((c) => c.target === wt);
  assert.ok(incCand !== undefined && incCand.decision.verdict === "keep");
  assert.equal(incCand.decision.reason, "automatic-retirement-opt-out");

  const staleRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      automatic: false,
      releasedAt: 1_700_000_000_000,
      forge: mergedForge(head, {
        now: 1_700_000_005_000,
        observedAt: 1_699_999_999_000,
      }),
    }),
  );
  const staleCand = staleRes.candidates.find((c) => c.target === wt);
  assert.ok(staleCand !== undefined && staleCand.decision.verdict === "keep");
  assert.equal(staleCand.decision.reason, "unknown-pr");

  const passRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      autoRetireEnabled: true,
      forge: mergedForge(head),
    }),
  );
  const passed = passRes.candidates.find((c) => c.target === wt);
  assert.ok(passed !== undefined);
  assert.equal(passed.decision.verdict, "pass");
  assert.ok(passed.context.forgeObservation !== undefined);
});

void test("F3 Gates 64 & 80: verified linked validation children are excluded from parent tree-walk/ignored while foreign nested repos stay rejected", async (t) => {
  const { root, repo, git, witness } = makeFixture(t);
  writeFileSync(join(repo, ".gitignore"), "val-child-*/\n");
  git(repo, "add", ".gitignore");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=fixture@localhost",
    "commit",
    "-m",
    "ignore validation children",
  );
  const head = git(repo, "rev-parse", "HEAD");
  const parentWt = join(root, "wt-parent");
  git(repo, "worktree", "add", "-b", "parent-b", parentWt);
  const child1 = join(parentWt, "val-child-1");
  git(repo, "worktree", "add", "-b", "child-1", child1);
  const parentAdmin = realpathSync(git(parentWt, "rev-parse", "--absolute-git-dir"));
  const child1Admin = realpathSync(git(child1, "rev-parse", "--absolute-git-dir"));
  agedTree(parentWt);
  agedTree(parentAdmin);
  agedTree(child1Admin);

  const step3 = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processes: cleanProc,
      validationChildren: new Map([[parentWt, [child1]]]),
    }),
  );
  assert.equal(step3.candidates.find((c) => c.target === parentWt)?.decision.verdict, "pass");
  assert.equal(step3.candidates.find((c) => c.target === child1)?.decision.verdict, "pass");

  // Without validationChildren declaration, parent sees nested repo -> Keep (nested-repository)
  const undeclared = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processes: cleanProc,
    }),
  );
  const undeclaredParent = undeclared.candidates.find((c) => c.target === parentWt);
  assert.ok(undeclaredParent !== undefined && undeclaredParent.decision.verdict === "keep");
  assert.equal(undeclaredParent.decision.reason, "nested-repository");
});

void test("git-index parser handles real Git v2 and v4 indexes and rejects corrupted checksums", (t) => {
  const { repo, git } = makeFixture(t, "git-idx-");
  mkdirSync(join(repo, "dir"), { recursive: true });
  writeFileSync(join(repo, "dir/alpha.txt"), "alpha\n");
  writeFileSync(join(repo, "dir/beta.txt"), "beta\n");
  git(repo, "add", "dir/alpha.txt", "dir/beta.txt");

  // Version 2
  const idxPath = join(repo, ".git", "index");
  const v2Raw = readFileSync(idxPath);
  const v2 = parseGitIndex(v2Raw, 20);
  assert.equal(v2.ok, true);
  assert.equal(v2.version, 2);
  const alpha = v2.entries.find((e) => e.path === "dir/alpha.txt");
  assert.ok(alpha !== undefined);
  assert.equal(alpha.oid, gitBlobHash(Buffer.from("alpha\n"), "sha1"));

  // Corrupted trailing checksum fails closed
  const bad = Buffer.from(v2Raw);
  bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 0xff;
  const badRes = parseGitIndex(bad, 20);
  assert.equal(badRes.ok, false);

  // Version 4 prefix-compressed
  git(repo, "update-index", "--index-version", "4");
  const v4Raw = readFileSync(idxPath);
  const v4 = parseGitIndex(v4Raw, 20);
  assert.equal(v4.ok, true);
  assert.equal(v4.version, 4);
  assert.ok(v4.entries.some((e) => e.path === "dir/alpha.txt"));
  assert.ok(v4.entries.some((e) => e.path === "dir/beta.txt"));
});

void test("Step 6.4 recovery-record: builds compact redacted record, enforces 16 MiB cap (O10), persists 0600, and fails closed on unusable journalDir", async (t) => {
  const { root, repo, common, head, git } = makeFixture(t, "rec-64-");
  const wt = join(root, "wt-rec");
  git(repo, "worktree", "add", "-b", "rec-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const pins = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin), {
    commonBytes: utf8PathBytes(common),
  });
  assert.equal(pins.ok, true);

  const baseInput = {
    attemptId: "att-64",
    commonBytes: utf8PathBytes(common),
    canonicalTargetBytes: utf8PathBytes(wt),
    rawTargetBytes: utf8PathBytes(wt),
    canonicalAdminBytes: utf8PathBytes(admin),
    pins: pins.pins,
    pointers: {
      gitFile: `gitdir: ${admin}`,
      adminGitdir: join(wt, ".git"),
      adminCommondir: "../..",
    },
    branch: "rec-b",
    headOid: head,
    sparseConfig: { enabled: false, skipWorktree: [] },
    ignoredEntries: [
      {
        path: ".env.local",
        kind: "file",
        size: 32,
        classification: "copied-config",
        proofRef: "https://user:pass@localhost/proof",
      },
    ],
    prunedDisposable: [],
    checkSummaries: {
      releasedAt: 900,
      sealedAt: 1100,
      processScanObservedAt: 1000,
    },
  };

  // Userinfo redacted in proofRef
  const built = buildRecoveryRecord(baseInput);
  assert.equal(built.ok, true);
  assert.ok(!built.serialized.includes("user:pass"));
  assert.ok(built.serialized.includes("<redacted>"));

  // O10: size cap enforced before any write
  const tooLarge = buildRecoveryRecord({ ...baseInput, maxBytes: 32 });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.reason, "inspection-incomplete");

  // Valid journalDir persists 0600 file cleanly
  const goodJournal = join(root, "journal-good");
  mkdirSync(goodJournal, { mode: 0o700 });
  const persisted = persistRecoveryRecord(baseInput, {
    target: wt,
    admin,
    journalDir: goodJournal,
    retryCommand: "R",
    recoveryCommand: "H",
  });
  assert.equal(persisted.ok, true);
  assert.equal(statSync(persisted.path).mode & 0o777, 0o600);

  // Matrix: unusable journalDir fails closed with record-failed (batchHalted: true)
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
  const underTmp = "/tmp/swarmready-s4-rec-tmp";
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
    const fail = persistRecoveryRecord(baseInput, {
      target: wt,
      admin,
      journalDir: dir,
      retryCommand: "R",
      recoveryCommand: "H",
    });
    assert.equal(fail.ok, false, name + " must fail closed");
    assert.equal(fail.reason, "record-failed", name);
  }
});

function encodeGitOffsetVarint(value: bigint): Buffer {
  const bytes: number[] = [Number(value & 0x7fn)];
  let rem = value >> 7n;
  while (rem > 0n) {
    rem -= 1n;
    bytes.push(0x80 | Number(rem & 0x7fn));
    rem >>= 7n;
  }
  bytes.reverse();
  return Buffer.from(bytes);
}

function finalizeIndex(body: Buffer, hashAlgorithm: "sha1" | "sha256" = "sha1"): Buffer {
  const checksum = createHash(hashAlgorithm).update(body).digest();
  return Buffer.concat([body, checksum]);
}

function buildHeader(version: number, count: number): Buffer {
  const hdr = Buffer.alloc(12);
  hdr.write("DIRC", 0, "ascii");
  hdr.writeUInt32BE(version, 4);
  hdr.writeUInt32BE(count, 8);
  return hdr;
}

function buildFixedEntry(oidLen: 20 | 32, flags: number, extFlags?: number): Buffer {
  const base = Buffer.alloc(40 + oidLen + 2 + (extFlags === undefined ? 0 : 2));
  base.writeUInt32BE(0o100644, 24);
  base.writeUInt16BE(flags, 40 + oidLen);
  if (extFlags !== undefined) base.writeUInt16BE(extFlags, 40 + oidLen + 2);
  return base;
}

void test("Item 1 (WL-gate-agreement): inventory and evaluateEligibility report the same unremovable-entry reason on ro-mounted target and ro-mounted admin", async (t) => {
  const { root, repo, git, witness } = makeFixture(t, "ro-agree-");
  const wt = join(root, "wt-ro");
  git(repo, "worktree", "add", "-b", "ro-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const head = git(wt, "rev-parse", "HEAD");
  agedTree(wt);
  agedTree(admin);

  // Case A: target on ro mount, admin on rw mount (ro mount supplied via shared processMount, NOT manual mountTable)
  const targetRoInfo =
    "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n" +
    `20 10 8:2 / ${wt} ro,relatime - ext4 /dev/sda2 ro\n`;
  const targetRoProvider = createLinuxProcessMountProvider({
    readMountinfo: () => targetRoInfo,
    processSource: cleanProc,
  });

  const eligTarget = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processMount: targetRoProvider,
    }),
  );
  const invTarget = await inventory({
    repo,
    cwd: repo,
    defaultBranch: "main",
    refs: [],
    patterns: [],
    ownership: "none",
    minIdleHours: 24,
    forge: mergedForge(head),
    processMount: targetRoProvider,
  });
  const eligRowT = eligTarget.candidates.find((c) => c.target === wt);
  const invRowT = invTarget.find((r) => r.path === wt);
  assert.ok(eligRowT !== undefined && eligRowT.decision.verdict === "keep");
  assert.ok(invRowT !== undefined);
  assert.equal(eligRowT.decision.reason, "unremovable-entry");
  assert.equal(invRowT.reason, eligRowT.decision.reason);
  assert.equal(invRowT.next, eligRowT.decision.next);

  // Case B: target on rw mount, admin ONLY on ro mount (also kills ro-admin mutant)
  const adminRoInfo =
    "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n" +
    `21 10 8:3 / ${admin} ro,relatime - ext4 /dev/sda3 ro\n`;
  const adminRoProvider = createLinuxProcessMountProvider({
    readMountinfo: () => adminRoInfo,
    processSource: cleanProc,
  });

  const eligAdmin = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processMount: adminRoProvider,
    }),
  );
  const invAdmin = await inventory({
    repo,
    cwd: repo,
    defaultBranch: "main",
    refs: [],
    patterns: [],
    ownership: "none",
    minIdleHours: 24,
    forge: mergedForge(head),
    processMount: adminRoProvider,
  });
  const eligRowA = eligAdmin.candidates.find((c) => c.target === wt);
  const invRowA = invAdmin.find((r) => r.path === wt);
  assert.ok(eligRowA !== undefined && eligRowA.decision.verdict === "keep");
  assert.ok(invRowA !== undefined);
  assert.equal(eligRowA.decision.reason, "unremovable-entry");
  assert.equal(invRowA.reason, eligRowA.decision.reason);
  assert.equal(invRowA.next, eligRowA.decision.next);
});

void test("Item 2 (security): git-index v4 varint rejects strip counts >= 2^31, 2^32, and over-long varints", () => {
  const entry1 = Buffer.concat([
    buildFixedEntry(20, 0),
    encodeGitOffsetVarint(0n),
    Buffer.from("dir/alpha.txt\0", "utf8"),
  ]);

  // Strip count = 2^31 (wraps to -2147483648 in 32-bit signed shifts)
  const idx2p31 = finalizeIndex(
    Buffer.concat([
      buildHeader(4, 2),
      entry1,
      buildFixedEntry(20, 0),
      encodeGitOffsetVarint(2n ** 31n),
      Buffer.from("beta.txt\0", "utf8"),
    ]),
  );
  assert.equal(parseGitIndex(idx2p31, 20).ok, false, "strip count 2^31 must be rejected");

  // Strip count = 2^32 (wraps to 0 in 32-bit signed shifts)
  const idx2p32 = finalizeIndex(
    Buffer.concat([
      buildHeader(4, 2),
      entry1,
      buildFixedEntry(20, 0),
      encodeGitOffsetVarint(2n ** 32n),
      Buffer.from("beta.txt\0", "utf8"),
    ]),
  );
  assert.equal(parseGitIndex(idx2p32, 20).ok, false, "strip count 2^32 must be rejected");

  // Over-long varint (11 bytes of continuation + terminator)
  const overlongVarint = Buffer.from([
    0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00,
  ]);
  const idxOverlong = finalizeIndex(
    Buffer.concat([
      buildHeader(4, 2),
      entry1,
      buildFixedEntry(20, 0),
      overlongVarint,
      Buffer.from("beta.txt\0", "utf8"),
    ]),
  );
  assert.equal(parseGitIndex(idxOverlong, 20).ok, false, "over-long varint must be rejected");
});

void test("Item 3: recovery-record sanitizes attemptId at write/read and validates persisted recovery-*.json", async (t) => {
  const { root, repo, common, head, git } = makeFixture(t, "rec-val-");
  const wt = join(root, "wt-rec-val");
  git(repo, "worktree", "add", "-b", "rec-val-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const pins = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin), {
    commonBytes: utf8PathBytes(common),
  });
  assert.equal(pins.ok, true);

  const goodJournal = join(root, "journal-val");
  mkdirSync(goodJournal, { mode: 0o700 });

  const makeInput = (attemptId: string) => ({
    attemptId,
    commonBytes: utf8PathBytes(common),
    canonicalTargetBytes: utf8PathBytes(wt),
    rawTargetBytes: utf8PathBytes(wt),
    canonicalAdminBytes: utf8PathBytes(admin),
    pins: pins.pins,
    pointers: {
      gitFile: `gitdir: ${admin}`,
      adminGitdir: join(wt, ".git"),
      adminCommondir: "../..",
    },
    branch: "rec-val-b",
    headOid: head,
    sparseConfig: { enabled: false, skipWorktree: [] },
    ignoredEntries: [],
    prunedDisposable: [],
    checkSummaries: { releasedAt: 900, sealedAt: 1100 },
  });

  // Traversal / invalid attemptIds must be rejected at write before any file is created
  for (const badId of [
    "",
    ".",
    "..",
    "../escape",
    "a/b",
    "a\\b",
    "a\0b",
    ".hidden",
    "a..b",
    "a".repeat(129),
  ]) {
    const builtBad = buildRecoveryRecord(makeInput(badId));
    assert.equal(
      builtBad.ok,
      false,
      `buildRecoveryRecord must reject attemptId ${JSON.stringify(badId)}`,
    );
    const persistedBad = persistRecoveryRecord(makeInput(badId), {
      target: wt,
      admin,
      journalDir: goodJournal,
      retryCommand: "R",
      recoveryCommand: "H",
    });
    assert.equal(
      persistedBad.ok,
      false,
      `persistRecoveryRecord must reject attemptId ${JSON.stringify(badId)}`,
    );
  }

  // Validating reader + attemptId sanitization at read
  assert.equal(isValidAttemptId("att-64_ok.1"), true);
  assert.equal(isValidAttemptId("../escape"), false);
  assert.equal(recoveryRecordPath(goodJournal, utf8PathBytes(wt), "../escape"), undefined);

  const persistedOk = persistRecoveryRecord(makeInput("att-valid-1"), {
    target: wt,
    admin,
    journalDir: goodJournal,
    retryCommand: "R",
    recoveryCommand: "H",
  });
  assert.equal(persistedOk.ok, true);
  const repoJournalDir = dirname(persistedOk.path);

  const readBack = readRecoveryRecordForAttempt({
    repoJournalDir,
    canonicalTargetBytes: utf8PathBytes(wt),
    attemptId: "att-valid-1",
    expectedCommonBytes: utf8PathBytes(common),
  });
  assert.equal(readBack.ok, true);
  assert.equal(readBack.record.attemptId, "att-valid-1");
  assert.equal(readBack.record.headOid, head);

  // Missing file -> reason: "missing"
  const missingRes = readRecoveryRecordForAttempt({
    repoJournalDir,
    canonicalTargetBytes: utf8PathBytes(wt),
    attemptId: "att-does-not-exist",
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.reason, "missing");

  // Traversal attemptId at read -> invalid without touching disk
  const traversalRead = readRecoveryRecordForAttempt({
    repoJournalDir,
    canonicalTargetBytes: utf8PathBytes(wt),
    attemptId: "../escape",
  });
  assert.equal(traversalRead.ok, false);
  assert.equal(traversalRead.reason, "invalid");

  // Symlink rejected by O_NOFOLLOW
  const symRecord = join(repoJournalDir, "recovery-symlink.json");
  symlinkSync(persistedOk.path, symRecord);
  const symRes = readRecoveryRecord({ path: symRecord });
  assert.equal(symRes.ok, false);
  assert.equal(symRes.reason, "invalid");

  // Too-wide permissions (0o644) rejected
  const widePath = join(repoJournalDir, "recovery-wide.json");
  writeFileSync(widePath, readFileSync(persistedOk.path), { mode: 0o644 });
  chmodSync(widePath, 0o644);
  const wideRes = readRecoveryRecord({ path: widePath });
  assert.equal(wideRes.ok, false);
  assert.equal(wideRes.reason, "invalid");

  // Oversized record rejected
  const capRes = readRecoveryRecord({ path: persistedOk.path, maxBytes: 16 });
  assert.equal(capRes.ok, false);
  assert.equal(capRes.reason, "invalid");

  // Mismatched expectedAttemptId / expectedTargetBytes / expectedCommonBytes rejected
  assert.equal(
    readRecoveryRecord({ path: persistedOk.path, expectedAttemptId: "other-att" }).ok,
    false,
  );
  assert.equal(
    readRecoveryRecord({ path: persistedOk.path, expectedTargetBytes: utf8PathBytes(admin) }).ok,
    false,
  );
  assert.equal(
    readRecoveryRecord({ path: persistedOk.path, expectedCommonBytes: utf8PathBytes(wt) }).ok,
    false,
  );

  // Invalid JSON and invalid UTF-8 rejected
  const badJsonPath = join(repoJournalDir, "recovery-bad-json.json");
  writeFileSync(badJsonPath, "{not-json", { mode: 0o600 });
  assert.equal(readRecoveryRecord({ path: badJsonPath }).ok, false);

  const badUtf8Path = join(repoJournalDir, "recovery-bad-utf8.json");
  writeFileSync(badUtf8Path, Buffer.from([0xff, 0xfe, 0x00]), { mode: 0o600 });
  assert.equal(readRecoveryRecord({ path: badUtf8Path }).ok, false);

  // Schema / type / bounds / path-field validation matrix
  const validObj = JSON.parse(readFileSync(persistedOk.path, "utf8")) as Record<string, unknown>;
  assert.equal(validateRecoveryRecord(validObj).ok, true);
  const badRecords: readonly [string, unknown][] = [
    ["null", null],
    ["array", []],
    ["bad schema", { ...validObj, schema: 2 }],
    ["traversal attemptId", { ...validObj, attemptId: "../evil" }],
    ["odd hex length", { ...validObj, canonicalTargetHex: "2f6" }],
    [
      "relative path hex",
      { ...validObj, canonicalTargetHex: Buffer.from("rel/path").toString("hex") },
    ],
    ["nul in path hex", { ...validObj, canonicalTargetHex: Buffer.from("/a\0b").toString("hex") }],
    [
      "bad pin",
      {
        ...validObj,
        pins: { ...(validObj.pins as object), target: { dev: "-1", ino: "1", birthtimeNs: "1" } },
      },
    ],
    [
      "userinfo in pointer",
      {
        ...validObj,
        pointers: { ...(validObj.pointers as object), gitFile: "https://u:p@localhost/x" },
      },
    ],
    ["bad headOid", { ...validObj, headOid: "not-a-sha" }],
    ["bad sparseConfig", { ...validObj, sparseConfig: { enabled: "yes", skipWorktree: [] } }],
    [
      "ignored traversal path",
      { ...validObj, ignoredEntries: [["../secret", "file", 1, "unknown"]] },
    ],
    [
      "ignored negative size",
      { ...validObj, ignoredEntries: [[".env", "file", -5, "copied-config"]] },
    ],
    [
      "ignored userinfo proofRef",
      {
        ...validObj,
        ignoredEntries: [[".env", "file", 5, "copied-config", "https://u:p@localhost/p"]],
      },
    ],
    ["pruned traversal prefix", { ...validObj, prunedDisposable: [["../tmp", "rule", "1", "2"]] }],
    ["pruned non-decimal ino", { ...validObj, prunedDisposable: [["dist", "rule", "1", "abc"]] }],
    ["bad checkSummaries", { ...validObj, checkSummaries: { releasedAt: -1, sealedAt: 1 } }],
    [
      "bad containerInspection",
      { ...validObj, checkSummaries: { releasedAt: 1, sealedAt: 2, containerInspection: "other" } },
    ],
  ];
  for (const [label, candidate] of badRecords) {
    assert.equal(
      validateRecoveryRecord(candidate).ok,
      false,
      `malformed record (${label}) must fail`,
    );
  }
});

void test("Item 4 (Gate 64 sticky rule): /tmp direct child passes, non-root foreign sticky parent gets move hint, root sticky with foreign entry stays unremovable-entry, 0755/0700 unchanged", async (t) => {
  const { root, repo, git, witness } = makeFixture(t, "sticky-rule-");
  const euid = process.geteuid?.() ?? 1000;
  const foreignUid = euid === 0 ? 1 : euid + 1;

  // 1. Direct child of /tmp owned by euid -> eligible (pass)
  const tmpChild = realpathSync(mkdtempSync("/tmp/sr-f15-direct-"));
  t.after(() => rmSync(tmpChild, { recursive: true, force: true }));
  rmSync(tmpChild, { recursive: true, force: true });
  git(repo, "worktree", "add", "-b", "tmp-direct", tmpChild);
  const tmpAdmin = realpathSync(git(tmpChild, "rev-parse", "--absolute-git-dir"));
  const head = git(tmpChild, "rev-parse", "HEAD");
  agedTree(tmpChild);
  agedTree(tmpAdmin);

  const tmpElig = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processes: cleanProc,
    }),
  );
  const tmpRow = tmpElig.candidates.find((c) => c.target === tmpChild);
  assert.equal(tmpRow?.decision.verdict, "pass", "direct child of /tmp with own entry must pass");

  // 2. Existing 0755 and 0700 rows unchanged -> pass
  const dir0755 = join(root, "box-0755");
  mkdirSync(dir0755, { mode: 0o755 });
  chmodSync(dir0755, 0o755);
  const wt0755 = join(dir0755, "wt-0755");
  git(repo, "worktree", "add", "-b", "b-0755", wt0755);
  chmodSync(wt0755, 0o755);
  const admin0755 = realpathSync(git(wt0755, "rev-parse", "--absolute-git-dir"));
  agedTree(wt0755);
  agedTree(admin0755);

  const dir0700 = join(root, "box-0700");
  mkdirSync(dir0700, { mode: 0o700 });
  const wt0700 = join(dir0700, "wt-0700");
  git(repo, "worktree", "add", "-b", "b-0700", wt0700);
  chmodSync(wt0700, 0o700);
  const admin0700 = realpathSync(git(wt0700, "rev-parse", "--absolute-git-dir"));
  agedTree(wt0700);
  agedTree(admin0700);

  const normalElig = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processes: cleanProc,
    }),
  );
  assert.equal(normalElig.candidates.find((c) => c.target === wt0755)?.decision.verdict, "pass");
  assert.equal(normalElig.candidates.find((c) => c.target === wt0700)?.decision.verdict, "pass");

  // 3. Sticky dir owned by another non-root user -> unremovable-entry with move hint (NOT chmod -R)
  const nonRootStickyElig = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processes: cleanProc,
      treeLstat: (p: string) => {
        const real = lstatSync(p);
        if (p === dir0755) {
          return {
            isDir: true,
            uid: foreignUid,
            mode: 0o041777,
            mtimeMs: real.mtimeMs,
          };
        }
        return { isDir: real.isDirectory(), uid: real.uid, mode: real.mode, mtimeMs: real.mtimeMs };
      },
    }),
  );
  const nonRootStickyRow = nonRootStickyElig.candidates.find((c) => c.target === wt0755);
  assert.ok(nonRootStickyRow !== undefined && nonRootStickyRow.decision.verdict === "keep");
  assert.equal(nonRootStickyRow.decision.reason, "unremovable-entry");
  assert.ok(
    nonRootStickyRow.decision.next.includes("git worktree move"),
    "non-root foreign sticky parent must advise moving under an owned directory",
  );
  assert.ok(
    !nonRootStickyRow.decision.next.includes("chmod -R"),
    "non-root foreign sticky parent must replace the chmod -R hint",
  );

  // 4. Root-owned sticky dir with a foreign entry -> unremovable-entry
  const rootStickyForeignElig = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processes: cleanProc,
      treeLstat: (p: string) => {
        const real = lstatSync(p);
        if (p === dir0755) {
          return { isDir: true, uid: 0, mode: 0o041777, mtimeMs: real.mtimeMs };
        }
        if (p === wt0755) {
          return {
            isDir: true,
            uid: foreignUid,
            mode: 0o040755,
            mtimeMs: real.mtimeMs,
          };
        }
        return { isDir: real.isDirectory(), uid: real.uid, mode: real.mode, mtimeMs: real.mtimeMs };
      },
    }),
  );
  const rootStickyForeignRow = rootStickyForeignElig.candidates.find((c) => c.target === wt0755);
  assert.ok(rootStickyForeignRow !== undefined && rootStickyForeignRow.decision.verdict === "keep");
  assert.equal(rootStickyForeignRow.decision.reason, "unremovable-entry");

  // Direct checkRemovabilityRoot edge cases: root sticky without 0o003, non-sticky foreign parent
  const rootStickyNoWorldWrite = checkRemovabilityRoot(wt0755, admin0755, undefined, (p) => {
    const real = lstatSync(p);
    if (p === dir0755) return { isDir: true, uid: 0, mode: 0o041755, mtimeMs: real.mtimeMs };
    return { isDir: real.isDirectory(), uid: real.uid, mode: real.mode, mtimeMs: real.mtimeMs };
  });
  assert.equal(rootStickyNoWorldWrite.ok, false);
  const foreignNonSticky = checkRemovabilityRoot(wt0755, admin0755, undefined, (p) => {
    const real = lstatSync(p);
    if (p === dir0755)
      return { isDir: true, uid: foreignUid, mode: 0o040777, mtimeMs: real.mtimeMs };
    return { isDir: real.isDirectory(), uid: real.uid, mode: real.mode, mtimeMs: real.mtimeMs };
  });
  assert.equal(foreignNonSticky.ok, false);
});

void test("Item 5 (mutants): 0600 dir, sticky subdir foreign child uid, and git-index bounds/extensions/sha256", async (t) => {
  const { root, repo, git, witness } = makeFixture(t, "mutants-");
  const euid = process.geteuid?.() ?? 1000;
  const foreignUid = euid === 0 ? 1 : euid + 1;
  const wt = join(root, "wt-mut");
  git(repo, "worktree", "add", "-b", "mut-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const sub = join(wt, "sub-mut");
  mkdirSync(sub, { mode: 0o755 });
  const childFile = join(sub, "f.txt");
  writeFileSync(childFile, "data\n");
  git(wt, "add", "sub-mut/f.txt");
  git(wt, "-c", "user.name=Test", "-c", "user.email=fixture@localhost", "commit", "-m", "sub");
  const head = git(wt, "rev-parse", "HEAD");
  agedTree(wt);
  agedTree(admin);

  // 0600 dir (readable+writable but not searchable) -> unremovable-entry
  chmodSync(sub, 0o600);
  try {
    const res0600 = await withTestGit(() =>
      evaluateEligibility({
        repo,
        cwd: repo,
        defaultBranch: "main",
        refs: [],
        patterns: [],
        ownership: "none",
        minIdleHours: 24,
        forge: mergedForge(head),
        stallWitness: witness,
        processes: cleanProc,
      }),
    );
    const row0600 = res0600.candidates.find((c) => c.target === wt);
    assert.ok(row0600 !== undefined && row0600.decision.verdict === "keep");
    assert.equal(row0600.decision.reason, "unremovable-entry");
  } finally {
    chmodSync(sub, 0o755);
  }

  // Sticky subdir inside target with foreign-owned file child -> unremovable-entry
  const resStickyChild = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      stallWitness: witness,
      processes: cleanProc,
      treeLstat: (p: string) => {
        const real = lstatSync(p);
        if (p === sub) {
          return { isDir: true, uid: euid, mode: 0o041755, mtimeMs: real.mtimeMs };
        }
        if (p === childFile) {
          return {
            isDir: false,
            uid: foreignUid,
            mode: 0o100644,
            mtimeMs: real.mtimeMs,
          };
        }
        return { isDir: real.isDirectory(), uid: real.uid, mode: real.mode, mtimeMs: real.mtimeMs };
      },
    }),
  );
  const rowStickyChild = resStickyChild.candidates.find((c) => c.target === wt);
  assert.ok(rowStickyChild !== undefined && rowStickyChild.decision.verdict === "keep");
  assert.equal(rowStickyChild.decision.reason, "unremovable-entry");

  // git-index parser boundary and extension cases
  assert.equal(parseGitIndex(Buffer.alloc(10), 20).ok, false, "truncated before header");
  assert.equal(
    parseGitIndex(finalizeIndex(Buffer.concat([Buffer.from("NOPE"), Buffer.alloc(8)])), 20).ok,
    false,
    "invalid magic",
  );
  assert.equal(parseGitIndex(finalizeIndex(buildHeader(1, 0)), 20).ok, false, "version 1 rejected");
  assert.equal(parseGitIndex(finalizeIndex(buildHeader(5, 0)), 20).ok, false, "version 5 rejected");
  assert.equal(
    parseGitIndex(finalizeIndex(Buffer.concat([buildHeader(2, 1), Buffer.alloc(10)])), 20).ok,
    false,
    "truncated entry header",
  );
  // Extended flag disallowed in v2
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([buildHeader(2, 1), buildFixedEntry(20, 0x4000), Buffer.from("a\0")]),
      ),
      20,
    ).ok,
    false,
    "extended flag in v2 rejected",
  );
  // Truncated extended flags in v3
  assert.equal(
    parseGitIndex(
      finalizeIndex(Buffer.concat([buildHeader(3, 1), buildFixedEntry(20, 0x4000)])),
      20,
    ).ok,
    false,
    "truncated v3 extended flags",
  );
  // Valid v3 entry with skipWorktree + intentToAdd flags
  const v3Path = Buffer.from("a.txt\0", "utf8");
  const v3EntryNoPad = Buffer.concat([buildFixedEntry(20, 0x4000 | 5, 0x6000), v3Path]);
  const v3Pad = Buffer.alloc((8 - (v3EntryNoPad.length % 8)) % 8);
  const v3Res = parseGitIndex(
    finalizeIndex(Buffer.concat([buildHeader(3, 1), v3EntryNoPad, v3Pad])),
    20,
  );
  assert.equal(v3Res.ok, true);
  assert.ok(v3Res.entries[0] !== undefined);
  assert.equal(v3Res.entries[0].skipWorktree, true);
  assert.equal(v3Res.entries[0].intentToAdd, true);

  // v2 unterminated path, nameLen mismatch, non-UTF-8 path, truncated padding
  assert.equal(
    parseGitIndex(
      finalizeIndex(Buffer.concat([buildHeader(2, 1), buildFixedEntry(20, 1), Buffer.from("a")])),
      20,
    ).ok,
    false,
    "v2 unterminated path",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(Buffer.concat([buildHeader(2, 1), buildFixedEntry(20, 3), Buffer.from("a\0")])),
      20,
    ).ok,
    false,
    "v2 nameLen mismatch",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([
          buildHeader(2, 1),
          buildFixedEntry(20, 2),
          Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x00, 0x00, 0x00]),
        ]),
      ),
      20,
    ).ok,
    false,
    "v2 non-UTF-8 path",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([buildHeader(2, 1), buildFixedEntry(20, 2), Buffer.from("ab\0")]),
      ),
      20,
    ).ok,
    false,
    "v2 truncated padding",
  );

  // v4 bounds: truncated varint, truncated continuation, stripCount > prevBytes, unterminated, non-UTF-8
  assert.equal(
    parseGitIndex(finalizeIndex(Buffer.concat([buildHeader(4, 1), buildFixedEntry(20, 0)])), 20).ok,
    false,
    "v4 truncated varint",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([buildHeader(4, 1), buildFixedEntry(20, 0), Buffer.from([0x80])]),
      ),
      20,
    ).ok,
    false,
    "v4 truncated varint continuation",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([buildHeader(4, 1), buildFixedEntry(20, 0), Buffer.from([0x05, 0x61, 0x00])]),
      ),
      20,
    ).ok,
    false,
    "v4 stripCount > prevBytes.length",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([buildHeader(4, 1), buildFixedEntry(20, 0), Buffer.from([0x00, 0x61])]),
      ),
      20,
    ).ok,
    false,
    "v4 unterminated path",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([buildHeader(4, 1), buildFixedEntry(20, 0), Buffer.from([0x00, 0xff, 0x00])]),
      ),
      20,
    ).ok,
    false,
    "v4 non-UTF-8 path",
  );

  // Extensions: valid TREE extension, truncated ext header, truncated ext body, split-index `link`
  const treeExt = Buffer.concat([Buffer.from("TREE"), Buffer.from([0, 0, 0, 2, 0x01, 0x02])]);
  assert.equal(
    parseGitIndex(finalizeIndex(Buffer.concat([buildHeader(2, 0), treeExt])), 20).ok,
    true,
    "valid TREE extension passes",
  );
  assert.equal(
    parseGitIndex(finalizeIndex(Buffer.concat([buildHeader(2, 0), Buffer.from("TREE")])), 20).ok,
    false,
    "truncated extension header",
  );
  assert.equal(
    parseGitIndex(
      finalizeIndex(
        Buffer.concat([buildHeader(2, 0), Buffer.from("TREE"), Buffer.from([0, 0, 0, 10, 0x01])]),
      ),
      20,
    ).ok,
    false,
    "truncated extension body",
  );
  const linkExt = Buffer.concat([Buffer.from("link"), Buffer.from([0, 0, 0, 0])]);
  const splitRes = parseGitIndex(finalizeIndex(Buffer.concat([buildHeader(2, 0), linkExt])), 20);
  assert.equal(splitRes.ok, false);
  assert.equal(splitRes.reason, "split-index");

  // SHA-256 index + gitBlobHash sha256
  const sha256Idx = finalizeIndex(buildHeader(2, 0), "sha256");
  const sha256Res = parseGitIndex(sha256Idx, 32);
  assert.equal(sha256Res.ok, true);
  assert.equal(sha256Res.hashAlgorithm, "sha256");
  assert.equal(gitBlobHash(Buffer.from("hi\n"), "sha256").length, 64);
});

void test("Item 6 (unusable-environment matrix E2E via CLI worktree inventory --json): corrupt/truncated/unreadable index and /tmp direct child yield structured rows, never crash", (t) => {
  const { root, repo, git } = makeFixture(t, "cli-matrix-");
  const cliPath = resolve(dirname(import.meta.filename), "../cli.ts");

  const wtCorrupt = join(root, "wt-corrupt-idx");
  git(repo, "worktree", "add", "-b", "corrupt-idx", wtCorrupt);
  const adminCorrupt = realpathSync(git(wtCorrupt, "rev-parse", "--absolute-git-dir"));
  writeFileSync(join(adminCorrupt, "index"), Buffer.from("NOT-A-VALID-GIT-INDEX"));

  const wtTrunc = join(root, "wt-trunc-idx");
  git(repo, "worktree", "add", "-b", "trunc-idx", wtTrunc);
  const adminTrunc = realpathSync(git(wtTrunc, "rev-parse", "--absolute-git-dir"));
  writeFileSync(join(adminTrunc, "index"), Buffer.from("DIRC\x00\x00\x00\x02"));

  const wtUnreadable = join(root, "wt-unreadable-idx");
  git(repo, "worktree", "add", "-b", "unreadable-idx", wtUnreadable);
  const adminUnreadable = realpathSync(git(wtUnreadable, "rev-parse", "--absolute-git-dir"));
  chmodSync(join(adminUnreadable, "index"), 0o000);
  t.after(() => {
    try {
      chmodSync(join(adminUnreadable, "index"), 0o600);
    } catch {
      // Ignore cleanup errors.
    }
  });

  const wtTmp = realpathSync(mkdtempSync("/tmp/sr-cli-tmp-"));
  t.after(() => rmSync(wtTmp, { recursive: true, force: true }));
  rmSync(wtTmp, { recursive: true, force: true });
  git(repo, "worktree", "add", "-b", "cli-tmp", wtTmp);
  const adminTmp = realpathSync(git(wtTmp, "rev-parse", "--absolute-git-dir"));
  agedTree(wtTmp);
  agedTree(adminTmp);

  const stdout = execFileSync(
    process.execPath,
    [
      cliPath,
      "worktree",
      "inventory",
      "--json",
      "--repo-dir",
      repo,
      "--ownership",
      "none",
      "--default-branch",
      "main",
      "--min-idle-hours",
      "24",
    ],
    { cwd: repo, env: baseEnv, stdio: ["ignore", "pipe", "pipe"] },
  ).toString("utf8");
  const envelope = JSON.parse(stdout) as {
    ok: boolean;
    data: { path: string; verdict: string; reason: string; next: string }[];
  };
  assert.equal(envelope.ok, true);
  const rows = envelope.data;
  assert.ok(Array.isArray(rows));

  for (const badPath of [wtCorrupt, wtTrunc, wtUnreadable]) {
    const row = rows.find((r) => r.path === badPath);
    assert.ok(row !== undefined, `missing row for ${badPath}`);
    assert.equal(row.verdict, "keep");
    assert.ok(row.reason.length > 0);
  }
  const tmpCliRow = rows.find((r) => r.path === wtTmp);
  assert.ok(tmpCliRow !== undefined);
  assert.equal(tmpCliRow.verdict, "keep");
  assert.notEqual(
    tmpCliRow.reason,
    "unremovable-entry",
    "direct child of /tmp with own entry must not be flagged unremovable-entry in CLI inventory",
  );
});

void test("r2 BLOCKING hang: readRecoveryRecord and persistRecoveryRecord reject a 0600 FIFO without blocking (O_NONBLOCK)", (t) => {
  const { root, repo, common, head, git } = makeFixture(t, "fifo-rec-");
  const fifoPath = join(root, "recovery-fifo.json");
  execFileSync("mkfifo", ["-m", "0600", fifoPath], {
    env: baseEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  chmodSync(fifoPath, 0o600);

  const recModuleUrl = pathToFileURL(
    resolve(dirname(import.meta.filename), "./recovery-record.ts"),
  ).href;
  const child = childProcess.spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { readRecoveryRecord } = await import(process.argv[1]);
       const res = readRecoveryRecord({ path: process.argv[2] });
       process.stdout.write(JSON.stringify(res));`,
      recModuleUrl,
      fifoPath,
    ],
    { env: baseEnv, timeout: 1500, encoding: "utf8" },
  );
  assert.equal(
    child.error,
    undefined,
    `readRecoveryRecord hung on 0600 FIFO: ${String(child.error)} (signal=${String(child.signal)})`,
  );
  assert.equal(child.status, 0, "child process exited non-zero: " + child.stderr);
  const parsed = JSON.parse(child.stdout) as { ok: boolean; reason?: string; detail?: string };
  assert.equal(parsed.ok, false);
  assert.equal(parsed.reason, "invalid");
  assert.match(parsed.detail ?? "", /not a regular file/u);

  // Verify persistRecoveryRecord also never hangs if journalDir is a 0600 FIFO
  const wt = join(root, "wt-fifo-persist");
  git(repo, "worktree", "add", "-b", "fifo-p", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const fifoJournal = join(root, "journal-fifo");
  execFileSync("mkfifo", ["-m", "0600", fifoJournal], {
    env: baseEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const persistFail = persistRecoveryRecord(
    {
      attemptId: "att-fifo",
      commonBytes: utf8PathBytes(common),
      canonicalTargetBytes: utf8PathBytes(wt),
      rawTargetBytes: utf8PathBytes(wt),
      canonicalAdminBytes: utf8PathBytes(admin),
      pins: {
        target: { dev: "1", ino: "1", birthtimeNs: "1" },
        gitFile: { dev: "1", ino: "2", birthtimeNs: "1" },
        admin: { dev: "1", ino: "3", birthtimeNs: "1" },
      },
      pointers: {
        gitFile: "gitdir: " + admin,
        adminGitdir: join(wt, ".git"),
        adminCommondir: "../..",
      },
      branch: "fifo-p",
      headOid: head,
      sparseConfig: { enabled: false, skipWorktree: [] },
      ignoredEntries: [],
      prunedDisposable: [],
      checkSummaries: { releasedAt: 100, sealedAt: 200 },
    },
    {
      target: wt,
      admin,
      journalDir: fifoJournal,
      retryCommand: "R",
      recoveryCommand: "H",
    },
  );
  assert.equal(persistFail.ok, false);
  assert.equal(persistFail.reason, "record-failed");
});
