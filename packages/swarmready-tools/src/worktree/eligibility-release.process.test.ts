import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync, pickProgram, withTestGit } from "../test/worktree-process.ts";
import {
  adminAdmissionKey,
  createLinuxAdmissionProvider,
  pathAdmissionKey,
  resourcePoolAdmissionKey,
} from "./admission.ts";
import { evaluateEligibility } from "./eligibility.ts";
import type { Forge } from "./forge.ts";
import { parseMounts } from "./mounts.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";
import { executeResourceRelease, type ClosePlan, type ReleaseStep } from "./release.ts";
import { readUserRetireConfig } from "./user-config.ts";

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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "s4-step34-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const stateDir = join(root, "state");
  const lockDir = join(stateDir, "locks");
  const journalDir = join(stateDir, "journal");
  const configDir = join(root, "config");
  mkdirSync(repo);
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  mkdirSync(journalDir, { recursive: true, mode: 0o700 });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: baseEnv, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "file.txt"), "hello\n");
  git(repo, "add", "file.txt");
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
  return { root, repo, common, head, stateDir, lockDir, journalDir, configDir, git };
}

function mergedForge(
  head: string,
  overrides: Partial<{
    now: number;
    observedAt: number;
    expiresAt: number;
    labels: string[];
    labelsComplete: boolean;
    complete: boolean;
  }> = {},
): Forge {
  const now = overrides.now ?? 1_700_000_000_000;
  const observedAt = overrides.observedAt ?? now - 1000;
  const expiresAt = overrides.expiresAt ?? now + 60_000;
  return {
    repository: "owner/repo",
    maxAgeMs: 60_000,
    now: () => now,
    lookup: (b) => ({
      complete: overrides.complete ?? true,
      observedAt,
      expiresAt,
      upstream: "present",
      pulls: [
        {
          number: 1,
          repository: "owner/repo",
          branch: b,
          state: "merged",
          head,
          labels: overrides.labels ?? [],
          labelsComplete: overrides.labelsComplete ?? true,
        },
      ],
    }),
  };
}

void test("Step 3: F15 unremovable-entry catches 0555 dir, non-writable parent, and ro mount/superblock while 0000 stays inspection-incomplete", async (t) => {
  const { root, repo, head, git } = makeFixture(t);
  const wt = join(root, "wt-f15");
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

  const cleanProc = () => ({ paths: [], complete: true, partial: false });

  // 1. 0o555 subdir -> unremovable-entry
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
        processes: cleanProc,
      }),
    );
    const row = res.candidates.find((c) => c.target === wt);
    assert.ok(row !== undefined);
    assert.equal(row.decision.verdict, "keep");
    assert.equal(row.decision.reason, "unremovable-entry");
    assert.ok(row.decision.next.includes("chmod -R u+rwX"));
  } finally {
    chmodSync(sub, 0o755);
  }

  // 2. 0o000 subdir -> inspection-incomplete (existing WL-incomplete-tree-inspection contract)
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
        processes: cleanProc,
      }),
    );
    const row = res.candidates.find((c) => c.target === wt);
    assert.ok(row !== undefined);
    assert.equal(row.decision.verdict, "keep");
    assert.equal(row.decision.reason, "inspection-incomplete");
  } finally {
    chmodSync(sub, 0o755);
  }

  // 3. Read-only superblock mount -> unremovable-entry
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
      processes: cleanProc,
      mountTable: roSuperblock,
    }),
  );
  const rowRo = resRo.candidates.find((c) => c.target === wt);
  assert.ok(rowRo !== undefined);
  assert.equal(rowRo.decision.verdict, "keep");
  assert.equal(rowRo.decision.reason, "unremovable-entry");
  assert.notEqual(head, newHead);
});

void test("Step 3: B4 automatic opt-out labels and global switch take precedence over unknown-pr, and F4 rejects pre-release forge", async (t) => {
  const { root, repo, head, git } = makeFixture(t);
  const wt = join(root, "wt-auto");
  git(repo, "worktree", "add", "-b", "auto-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  agedTree(wt);
  agedTree(admin);

  const cleanProc = () => ({ paths: [], complete: true, partial: false });
  const baseOpts = () => ({
    repo,
    cwd: repo,
    defaultBranch: "main",
    refs: [] as string[],
    patterns: [] as string[],
    ownership: "none",
    minIdleHours: 24,
    processes: cleanProc,
    automatic: true,
    optOutLabels: ["keep-worktree"],
  });

  // Global switch off -> automatic-retirement-opt-out
  const offRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      autoRetireEnabled: false,
      forge: mergedForge(head),
    }),
  );
  assert.equal(offRes.candidates.find((c) => c.target === wt)?.decision.verdict, "keep");
  const offDecision = offRes.candidates.find((c) => c.target === wt)?.decision;
  assert.equal(
    offDecision?.verdict === "keep" ? offDecision.reason : "",
    "automatic-retirement-opt-out",
  );

  // Opt-out label present -> automatic-retirement-opt-out (not masked by unknown-pr)
  const labelRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      autoRetireEnabled: true,
      forge: mergedForge(head, { labels: ["Keep-Worktree"] }),
    }),
  );
  const labelDecision = labelRes.candidates.find((c) => c.target === wt)?.decision;
  assert.equal(
    labelDecision?.verdict === "keep" ? labelDecision.reason : "",
    "automatic-retirement-opt-out",
  );

  // Incomplete labels in auto mode -> automatic-retirement-opt-out (never masked by unknown-pr)
  const incompleteLabelsRes = await withTestGit(() =>
    evaluateEligibility({
      ...baseOpts(),
      autoRetireEnabled: true,
      forge: mergedForge(head, { labelsComplete: false }),
    }),
  );
  const incDecision = incompleteLabelsRes.candidates.find((c) => c.target === wt)?.decision;
  assert.equal(
    incDecision?.verdict === "keep" ? incDecision.reason : "",
    "automatic-retirement-opt-out",
  );

  // F4: pre-release forge observation (observedAt < releasedAt) fails closed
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
  const staleDecision = staleRes.candidates.find((c) => c.target === wt)?.decision;
  assert.equal(staleDecision?.verdict === "keep" ? staleDecision.reason : "", "unknown-pr");

  // Clean eligible auto checkout passes and records forgeObservation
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

void test("Step 3: #584 incomplete process scan keeps candidate in eligibility (zero retirements)", async (t) => {
  const { root, repo, head, git } = makeFixture(t);
  const wt = join(root, "wt-584");
  git(repo, "worktree", "add", "-b", "b584", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  agedTree(wt);
  agedTree(admin);
  writeFileSync(join(wt, "file.txt"), "dirty\n");

  const res = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head),
      processes: () => ({
        paths: [],
        complete: false,
        partial: true,
        match: () => ({ active: false, exposed: false }),
      }),
    }),
  );
  const row = res.candidates.find((c) => c.target === wt);
  assert.ok(row !== undefined);
  assert.equal(row.decision.verdict, "keep");
  assert.equal(row.decision.reason, "unknown-checkout-process");
});

void test("Step 3: user preference reader handles absent, off, autoRetireEnabled, and unsafe symlink", async (t) => {
  const { configDir } = makeFixture(t);
  const missingPath = join(configDir, "missing.json");
  const missing = await readUserRetireConfig({ configPath: missingPath });
  assert.equal(missing.status, "ok");
  assert.equal(missing.retire, "advise");

  const cfgPath = join(configDir, "worktree.json");
  writeFileSync(cfgPath, JSON.stringify({ retire: "off", autoRetireEnabled: false }), {
    mode: 0o600,
  });
  const off = await readUserRetireConfig({ configPath: cfgPath });
  assert.equal(off.status, "disabled");
  assert.equal(off.reason, "user-retirement-disabled");

  const linkPath = join(configDir, "link.json");
  symlinkSync(cfgPath, linkPath);
  const bad = await readUserRetireConfig({ configPath: linkPath });
  assert.equal(bad.status, "unknown");
  assert.equal(bad.reason, "unknown-retirement-preference");
});

void test("Step 4: F9/F12 rechecks, WL-unsafe-record-entry, WL-release-plan, WL-release-progress resume, rank-2 pool lock, and SIGTERM-ignoring hook", async (t) => {
  const { root, repo, common, lockDir, journalDir, configDir, git } = makeFixture(t);
  const wt = join(root, "wt-rel");
  git(repo, "worktree", "add", "-b", "rel-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const recordDir = join(root, "records");
  mkdirSync(recordDir, { recursive: true, mode: 0o700 });
  const cfgPath = join(configDir, "worktree.json");
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: true }), {
    mode: 0o600,
  });

  const admission = createLinuxAdmissionProvider({
    lockDir,
  });
  const keys = [pathAdmissionKey(common, wt), adminAdmissionKey(common, admin)];
  const hold = await admission.acquire(keys, "exclusive", performance.now() + 2000);
  assert.ok(hold);
  t.after(() => admission.release(hold));

  const nodeBin = await pickProgram(process.execPath);
  assert.ok(nodeBin);

  // 1. WL-unsafe-record-entry: symlink in recordDir rejected with zero override
  const badLink = join(recordDir, "bad-link");
  symlinkSync(cfgPath, badLink);
  const unsafeRes = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    recordDir,
    allowDiscardOverride: true,
    plan: { ownerTarget: wt, steps: [] },
    expectedPlanSha256: createHash("sha256")
      .update(JSON.stringify({ ownerTarget: wt, steps: [] }))
      .digest("hex"),
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(unsafeRes.ok, false);
  assert.equal(unsafeRes.reason, "unsafe-record-entry");
  rmSync(badLink);

  // 2. WL-release-plan: tampered digest rejected with zero releases
  const plan: ClosePlan = {
    ownerTarget: wt,
    steps: [
      {
        id: "step-1",
        ownerTarget: wt,
        program: nodeBin,
        args: ["-e", "process.exit(0)"],
      },
    ],
  };
  const badPlanRes = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    recordDir,
    plan,
    expectedPlanSha256: "0".repeat(64),
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(badPlanRes.ok, false);
  assert.equal(badPlanRes.reason, "release-plan-invalid");

  // 3. WL-release-progress + O14 rank-2 pool lock + preserved by policy + resume
  const marker1 = join(root, "ran-1");
  const marker2 = join(root, "ran-2");
  const failFlag = join(root, "fail-2");
  writeFileSync(failFlag, "1");
  const multiPlan: ClosePlan = {
    ownerTarget: wt,
    steps: [
      {
        id: "s1-pool",
        ownerTarget: wt,
        poolKey: "dev-port-pool",
        program: nodeBin,
        args: [
          "-e",
          `const fs = require("node:fs"); fs.appendFileSync(${JSON.stringify(marker1)}, "1\\n");`,
        ],
      },
      {
        id: "s2-preserved",
        ownerTarget: wt,
        preserveByPolicy: true,
      },
      {
        id: "s3-fail-then-pass",
        ownerTarget: wt,
        program: nodeBin,
        args: [
          "-e",
          `const fs = require("node:fs"); if (fs.existsSync(${JSON.stringify(failFlag)})) process.exit(1); fs.appendFileSync(${JSON.stringify(marker2)}, "1\\n");`,
        ],
      },
    ] satisfies ReleaseStep[],
  };
  const multiDigest = createHash("sha256").update(JSON.stringify(multiPlan)).digest("hex");

  // First run: s1 completes, s2 preserved by policy, s3 fails -> release-failed -> F (mutated: true)
  const firstRun = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    recordDir,
    attemptId: "attempt-resume-1",
    plan: multiPlan,
    expectedPlanSha256: multiDigest,
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(firstRun.ok, false);
  assert.equal(firstRun.reason, "release-failed");
  assert.equal(firstRun.mutated, true);
  assert.equal(readFileSync(marker1, "utf8"), "1\n");
  assert.equal(existsSync(marker2), false);

  // Resume run: s1 is skipped (not re-executed!), s2 stays preserved by policy, s3 succeeds!
  rmSync(failFlag);
  const secondRun = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    recordDir,
    attemptId: "attempt-resume-1",
    plan: multiPlan,
    expectedPlanSha256: multiDigest,
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(secondRun.ok, true);
  assert.equal(readFileSync(marker1, "utf8"), "1\n", "s1 must not re-run on resume");
  assert.equal(readFileSync(marker2, "utf8"), "1\n", "s3 must run on resume");
  assert.deepEqual(
    secondRun.receipts.map((r) => [r.id, r.status]),
    [
      ["s1-pool", "completed"],
      ["s2-preserved", "preserved by policy"],
      ["s3-fail-then-pass", "completed"],
    ],
  );

  // 4. O14 rank-2 pool lock timeout -> admission-timeout with next: R and diagnostic: fuser -v
  const poolKey = resourcePoolAdmissionKey(common, "contended-pool");
  const poolHold = await admission.acquire([poolKey], "exclusive", performance.now() + 2000);
  assert.ok(poolHold);
  try {
    const poolPlan: ClosePlan = {
      ownerTarget: wt,
      steps: [
        {
          id: "contended",
          ownerTarget: wt,
          poolKey: "contended-pool",
          program: nodeBin,
          args: ["-e", "process.exit(0)"],
        },
      ],
    };
    const contendedRes = await executeResourceRelease({
      common,
      target: wt,
      admin,
      admission,
      hold,
      journalDir,
      userConfigPath: cfgPath,
      attemptId: "attempt-pool-timeout",
      admitBudgetMs: 120,
      plan: poolPlan,
      expectedPlanSha256: createHash("sha256").update(JSON.stringify(poolPlan)).digest("hex"),
      retryCommand: "R",
      resourceRetryCommand: "F",
      recoveryCommand: "H",
    });
    assert.equal(contendedRes.ok, false);
    assert.equal(contendedRes.reason, "admission-timeout");
    assert.equal(contendedRes.next, "R");
    assert.equal(contendedRes.diagnostic?.startsWith("fuser -v "), true);
  } finally {
    await admission.release(poolHold);
  }

  // 5. Child that ignores SIGTERM is killed cleanly by SIGKILL within D_release without hanging
  const ignoreSigtermPlan: ClosePlan = {
    ownerTarget: wt,
    steps: [
      {
        id: "ignores-sigterm",
        ownerTarget: wt,
        program: nodeBin,
        args: ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
        stepTimeoutMs: 250,
      },
    ],
  };
  const sigtermRes = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    attemptId: "attempt-sigterm",
    releaseBudgetMs: 500,
    plan: ignoreSigtermPlan,
    expectedPlanSha256: createHash("sha256")
      .update(JSON.stringify(ignoreSigtermPlan))
      .digest("hex"),
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(sigtermRes.ok, false);
  assert.equal(sigtermRes.reason, "release-failed");
  assert.equal(sigtermRes.mutated, true);

  // 6. F9 mid-run flip of global automatic switch -> automatic-retirement-opt-out
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: false }), {
    mode: 0o600,
  });
  const f9Res = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    automatic: true,
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(f9Res.ok, false);
  assert.equal(f9Res.reason, "automatic-retirement-opt-out");

  // 7. F12 external lock unlink -> admission-lost
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: true }), {
    mode: 0o600,
  });
  const [firstLockPath] = admission.lockPaths(hold);
  assert.ok(firstLockPath !== undefined && firstLockPath !== "");
  rmSync(firstLockPath);
  const f12Res = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(f12Res.ok, false);
  assert.equal(f12Res.reason, "admission-lost");
  assert.equal(typeof createLinuxProcessMountProvider().readMountSnapshot, "function");
});

void test("Step 4.2: WL-validation-children retire children before parent release and re-check parent with zero exclusions", async (t) => {
  const { root, repo, common, lockDir, journalDir, configDir, git } = makeFixture(t);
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
  const child2 = join(parentWt, "val-child-2");
  git(repo, "worktree", "add", "-b", "child-1", child1);
  git(repo, "worktree", "add", "-b", "child-2", child2);

  const parentAdmin = realpathSync(git(parentWt, "rev-parse", "--absolute-git-dir"));
  const child1Admin = realpathSync(git(child1, "rev-parse", "--absolute-git-dir"));
  const child2Admin = realpathSync(git(child2, "rev-parse", "--absolute-git-dir"));
  agedTree(parentWt);
  agedTree(parentAdmin);
  agedTree(child1Admin);
  agedTree(child2Admin);

  const cfgPath = join(configDir, "worktree.json");
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: true }), {
    mode: 0o600,
  });

  // Step 3 with verified validation children excluded passes parent!
  const cleanProc = () => ({ paths: [], complete: true, partial: false });
  const step3 = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: {
        repository: "owner/repo",
        maxAgeMs: 60_000,
        now: () => 1_700_000_000_000,
        lookup: (b) => ({
          complete: true,
          observedAt: 1_699_999_999_000,
          expiresAt: 1_700_000_060_000,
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
      processes: cleanProc,
      validationChildren: new Map([[parentWt, [child1, child2]]]),
    }),
  );
  assert.equal(step3.candidates.find((c) => c.target === parentWt)?.decision.verdict, "pass");
  assert.equal(step3.candidates.find((c) => c.target === child1)?.decision.verdict, "pass");
  assert.equal(step3.candidates.find((c) => c.target === child2)?.decision.verdict, "pass");

  // Step 4 retires children in order BEFORE parent step runs, then re-checks parent!
  const admission = createLinuxAdmissionProvider({ lockDir });
  const keys = [
    pathAdmissionKey(common, parentWt),
    pathAdmissionKey(common, child1),
    pathAdmissionKey(common, child2),
    adminAdmissionKey(common, parentAdmin),
    adminAdmissionKey(common, child1Admin),
    adminAdmissionKey(common, child2Admin),
  ];
  const hold = await admission.acquire(keys, "exclusive", performance.now() + 2000);
  assert.ok(hold);
  t.after(() => admission.release(hold));

  const order: string[] = [];
  const nodeBin = await pickProgram(process.execPath);
  assert.ok(nodeBin);
  const parentPlan: ClosePlan = {
    ownerTarget: parentWt,
    steps: [
      {
        id: "parent-release",
        ownerTarget: parentWt,
        program: nodeBin,
        args: ["-e", "process.exit(0)"],
      },
    ],
  };

  const relRes = await executeResourceRelease({
    common,
    target: parentWt,
    admin: parentAdmin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    plan: parentPlan,
    expectedPlanSha256: createHash("sha256").update(JSON.stringify(parentPlan)).digest("hex"),
    validationChildren: [
      {
        target: child1,
        admin: child1Admin,
        common,
        retireChild: async () => {
          order.push("child1");
          return { ok: true };
        },
      },
      {
        target: child2,
        admin: child2Admin,
        common,
        retireChild: async () => {
          order.push("child2");
          return { ok: true };
        },
      },
    ],
    recheckParentAfterChildren: async () => {
      order.push("recheck-parent");
      return { ok: true };
    },
    onStepStart: (id) => {
      order.push(id);
    },
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(relRes.ok, true);
  assert.deepEqual(order, ["child1", "child2", "recheck-parent", "parent-release"]);
});
