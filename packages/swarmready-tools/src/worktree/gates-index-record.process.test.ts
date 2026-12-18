import assert from "node:assert/strict";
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
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync, withTestGit } from "../test/worktree-process.ts";
import { evaluateEligibility } from "./eligibility.ts";
import type { Forge } from "./forge.ts";
import { gitBlobHash, parseGitIndex } from "./git-index.ts";
import { inventory } from "./inventory.ts";
import { utf8PathBytes } from "./journal.ts";
import { isTmpPath } from "./lock-dir.ts";
import { parseMounts } from "./mounts.ts";
import { buildRecoveryRecord, persistRecoveryRecord } from "./recovery-record.ts";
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
