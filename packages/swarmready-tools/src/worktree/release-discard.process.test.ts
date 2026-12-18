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
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { execFileSync, pickProgram, spawn } from "../test/worktree-process.ts";
import {
  adminAdmissionKey,
  createLinuxAdmissionProvider,
  pathAdmissionKey,
  resourcePoolAdmissionKey,
} from "./admission.ts";
import { executeManualEvidenceDiscard } from "./discard.ts";
import { utf8PathBytes } from "./journal.ts";
import { isTmpPath } from "./lock-dir.ts";
import { parseMounts } from "./mounts.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";
import { captureCheckoutPins } from "./recovery.ts";
import { executeResourceRelease, type ClosePlan, type ReleaseStep } from "./release.ts";
import { readUserRetireConfig } from "./user-config.ts";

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

function makeFixture(t: TestContext, prefix = "rel-disc-") {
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
  const lockDir = join(root, "locks");
  const journalDir = join(root, "journal");
  const configDir = join(root, "config");
  const quarantineDir = join(root, "quarantine");
  mkdirSync(repo);
  mkdirSync(lockDir, { mode: 0o700 });
  mkdirSync(journalDir, { mode: 0o700 });
  mkdirSync(configDir, { mode: 0o700 });
  mkdirSync(quarantineDir, { mode: 0o700 });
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
  return { root, repo, common, head, lockDir, journalDir, configDir, quarantineDir, git };
}

void test("r1 BLOCKING: superviseMutator settles with failure, kills group, and exits non-zero in a standalone Node process on timeout", async (t) => {
  const root = realpathSync(mkdtempSync(join(nonTmpRoot(), "sup-standalone-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pidFile = join(root, "child.pid");
  const gitUrl = pathToFileURL(join(import.meta.dirname, "git.ts")).href;
  const gitProgramUrl = pathToFileURL(join(import.meta.dirname, "git-program.ts")).href;

  // Standalone Node script with NO node:test keep-alive handles: if superviseMutator
  // unrefs its post-timeout poll timer, the event loop drains and Node exits 0 without settling.
  const driver = [
    `import { superviseMutator } from ${JSON.stringify(gitUrl)};`,
    `import { nodeProgram } from ${JSON.stringify(gitProgramUrl)};`,
    `async function main() {`,
    `  const node = nodeProgram();`,
    `  if (!node) process.exit(99);`,
    `  const childCode = 'const fs = require("node:fs"); fs.writeFileSync(' + ${JSON.stringify(JSON.stringify(pidFile))} + ', String(process.pid)); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);';`,
    `  const res = await superviseMutator(node, ["-e", childCode], {`,
    `    cwd: ${JSON.stringify(root)},`,
    `    env: process.env,`,
    `    timeoutMs: 250,`,
    `  });`,
    `  process.stdout.write(JSON.stringify(res) + "\\n");`,
    `  process.exit(res.ok ? 0 : 42);`,
    `}`,
    `void main();`,
  ].join("\n");

  const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      const proc = spawn(process.execPath, ["--input-type=module", "-e", driver], {
        cwd: root,
        env: baseEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      proc.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      proc.once("exit", (code) => resolve({ code, stdout, stderr }));
    },
  );

  assert.equal(
    result.code,
    42,
    `standalone process must settle and exit non-zero (42), got ${String(result.code)}; stdout=${result.stdout}; stderr=${result.stderr}`,
  );
  const parsed = JSON.parse(result.stdout.trim()) as {
    ok: boolean;
    timedOut: boolean;
    groupSurvived: boolean;
  };
  assert.equal(parsed.ok, false);
  assert.equal(parsed.timedOut, true);
  assert.equal(parsed.groupSurvived, false);

  // Confirm the SIGTERM-ignoring child we spawned is actually dead.
  if (existsSync(pidFile)) {
    const childPid = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(childPid) && childPid > 1) {
      assert.throws(
        () => process.kill(childPid, 0),
        (err: unknown) => (err as NodeJS.ErrnoException).code === "ESRCH",
      );
    }
  }
});

void test("Step 3/4: user preference reader handles absent, off, autoRetireEnabled, and unsafe symlink", async (t) => {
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

  const admission = createLinuxAdmissionProvider({ lockDir });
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

void test("Step 4.2: WL-validation-children retire children before parent release and re-check parent", async (t) => {
  const { root, repo, common, lockDir, journalDir, configDir, git } = makeFixture(t);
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

  // 6. Digest mismatch with occupied original (EEXIST on restore) -> discard-recovery-required -> H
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

void test("Matrix (Step 4): unusable journalDir cases fail closed with record-failed and SIGTERM-ignoring validation child is killed within D_release", async (t) => {
  const { root, repo, common, lockDir, configDir, git } = makeFixture(t, "s4-mat-rel-");
  const wt = join(root, "wt-mat");
  git(repo, "worktree", "add", "-b", "mat-rel-b", wt);
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  const cfgPath = join(configDir, "worktree.json");
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: true }), {
    mode: 0o600,
  });

  const admission = createLinuxAdmissionProvider({ lockDir });
  const hold = await admission.acquire(
    [pathAdmissionKey(common, wt), adminAdmissionKey(common, admin)],
    "exclusive",
    performance.now() + 2000,
  );
  assert.ok(hold);
  t.after(() => admission.release(hold));

  const nodeBin = await pickProgram(process.execPath);
  assert.ok(nodeBin);
  const plan: ClosePlan = {
    ownerTarget: wt,
    steps: [{ id: "noop", ownerTarget: wt, program: nodeBin, args: ["-e", "process.exit(0)"] }],
  };
  const planSha = createHash("sha256").update(JSON.stringify(plan)).digest("hex");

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
  const underTmp = "/tmp/swarmready-s4-rel-tmp";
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
    const res = await executeResourceRelease({
      common,
      target: wt,
      admin,
      admission,
      hold,
      journalDir: dir,
      userConfigPath: cfgPath,
      plan,
      expectedPlanSha256: planSha,
      retryCommand: "R",
      resourceRetryCommand: "F",
      recoveryCommand: "H",
    });
    assert.equal(res.ok, false, name + " must fail closed in release");
    assert.equal(res.reason, "record-failed", name);
  }

  // SIGTERM-ignoring validation child (spawned by test) killed within D_release
  const childJournal = join(root, "journal-sigterm");
  mkdirSync(childJournal, { mode: 0o700 });
  const childPlan: ClosePlan = {
    ownerTarget: wt,
    steps: [
      {
        id: "val-child-ignores-sigterm",
        ownerTarget: wt,
        program: nodeBin,
        args: ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
        stepTimeoutMs: 250,
      },
    ],
  };
  const sigRes = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir: childJournal,
    userConfigPath: cfgPath,
    releaseBudgetMs: 500,
    plan: childPlan,
    expectedPlanSha256: createHash("sha256").update(JSON.stringify(childPlan)).digest("hex"),
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(sigRes.ok, false);
  assert.equal(sigRes.reason, "release-failed");
  assert.equal(sigRes.mutated, true);
});
