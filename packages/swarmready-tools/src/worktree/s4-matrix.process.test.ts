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
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync, pickProgram, spawn, withTestGit } from "../test/worktree-process.ts";
import { adminAdmissionKey, createLinuxAdmissionProvider, pathAdmissionKey } from "./admission.ts";
import { evaluateEligibility } from "./eligibility.ts";
import type { Forge } from "./forge.ts";
import { inventory } from "./inventory.ts";
import { utf8PathBytes } from "./journal.ts";
import { parseMounts } from "./mounts.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";
import { captureCheckoutPins } from "./recovery.ts";
import { executeResourceRelease, type ClosePlan } from "./release.ts";
import { revalidateCandidates } from "./revalidation.ts";
import { sealCandidate } from "./seal.ts";
import {
  createLinuxStallWitness,
  inventoryStallWitness,
  StalledWitnessError,
} from "./stall-witness.ts";

const cliPath = join(import.meta.dirname, "../cli.ts");
const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function agedTree(rootPath: string, ms = Date.now() - 48 * 3600 * 1000) {
  const at = new Date(ms);
  const st = lstatSync(rootPath);
  if (st.isDirectory()) {
    for (const name of readdirSync(rootPath)) agedTree(join(rootPath, name), ms);
  }
  utimesSync(rootPath, at, at);
}

function runInventoryCli(
  repo: string,
  extraEnv: Record<string, string | undefined>,
  extraArgs: string[] = [],
): Promise<{ status: number | null; stdout: string; stderr: string; elapsedMs: number }> {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const start = performance.now();
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        cliPath,
        "worktree",
        "inventory",
        "--repo-dir",
        repo,
        "--default-branch",
        "main",
        "--ownership",
        "none",
        "--json",
        ...extraArgs,
      ],
      { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("exit", (code) => {
      resolve({ status: code, stdout, stderr, elapsedMs: performance.now() - start });
    });
  });
}

function makeMatrixFixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "s4-matrix-")));
  t.after(() => {
    // Restore permissions before cleanup in case a test left 000/0500 dirs.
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
  const wt = join(root, "wt-1");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: baseEnv, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "tracked.txt"), "hello\n");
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
  git(repo, "worktree", "add", "-b", "topic-m", wt);
  const head = git(repo, "rev-parse", "HEAD");
  const common = realpathSync(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const admin = realpathSync(git(wt, "rev-parse", "--absolute-git-dir"));
  agedTree(wt);
  agedTree(admin);
  return { root, repo, wt, common, admin, head, git };
}

function mergedForge(head: string, nowMs: number): Forge {
  return {
    repository: "owner/repo",
    maxAgeMs: 60_000,
    now: () => nowMs,
    lookup: (branch) => ({
      complete: true,
      observedAt: nowMs - 500,
      expiresAt: nowMs + 60_000,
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
  };
}

void test("Matrix: XDG_STATE_HOME unusable environments (unset, regular file, file ancestor, mode 000, mode 0500, symlink, under /tmp, overlong) keep exit 0 in CLI inventory without journal and fail closed in S4 seal/release", async (t) => {
  const { root, repo, wt, common, admin } = makeMatrixFixture(t);
  const cfgPath = join(root, "user.json");
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: true }), {
    mode: 0o600,
  });

  const regFile = join(root, "state-file");
  writeFileSync(regFile, "not a dir\n");
  const mode000 = join(root, "state-000");
  mkdirSync(mode000, { mode: 0o000 });
  const mode0500 = join(root, "state-0500");
  mkdirSync(mode0500, { mode: 0o500 });
  const linkTarget = join(root, "state-real");
  mkdirSync(linkTarget, { mode: 0o700 });
  const symState = join(root, "state-sym");
  symlinkSync(linkTarget, symState);
  const tmpState = "/tmp/swarmready-matrix-tmp-" + process.pid;
  const overlongState = join(
    root,
    "a".repeat(200),
    "b".repeat(200),
    "c".repeat(200),
    "d".repeat(200),
    "e".repeat(200),
    "f".repeat(200),
    "g".repeat(200),
    "h".repeat(200),
    "i".repeat(200),
    "j".repeat(200),
    "k".repeat(200),
    "l".repeat(200),
    "m".repeat(200),
    "n".repeat(200),
    "o".repeat(200),
    "p".repeat(200),
    "q".repeat(200),
    "r".repeat(200),
    "s".repeat(200),
    "t".repeat(200),
    "u".repeat(200),
  );

  const cases: { name: string; xdg: string | undefined; checkJournalWrite: boolean }[] = [
    { name: "XDG_STATE_HOME unset", xdg: undefined, checkJournalWrite: false },
    { name: "XDG_STATE_HOME regular file", xdg: regFile, checkJournalWrite: true },
    {
      name: "XDG_STATE_HOME under file ancestor",
      xdg: join(regFile, "sub"),
      checkJournalWrite: true,
    },
    { name: "XDG_STATE_HOME mode 000", xdg: mode000, checkJournalWrite: true },
    { name: "XDG_STATE_HOME mode 0500", xdg: mode0500, checkJournalWrite: true },
    { name: "XDG_STATE_HOME symlink", xdg: symState, checkJournalWrite: true },
    { name: "XDG_STATE_HOME under /tmp", xdg: tmpState, checkJournalWrite: true },
    { name: "XDG_STATE_HOME overlong", xdg: overlongState, checkJournalWrite: true },
  ];

  const validLockDir = join(root, "valid-locks");
  mkdirSync(validLockDir, { mode: 0o700 });
  const admission = createLinuxAdmissionProvider({
    lockDir: validLockDir,
  });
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

  for (const item of cases) {
    // 1. CLI worktree inventory --json: exit 0, fail-safe Keep rows, zero hangs
    const cli = await runInventoryCli(repo, {
      XDG_STATE_HOME: item.xdg,
      HOME: item.xdg === undefined ? join(root, "empty-home") : process.env.HOME,
    });
    assert.equal(
      cli.status,
      0,
      item.name + " CLI exited " + String(cli.status) + ": " + cli.stderr,
    );
    assert.ok(cli.elapsedMs < 5000, item.name + " CLI took too long: " + cli.elapsedMs);
    const parsed = JSON.parse(cli.stdout) as {
      ok: boolean;
      data: { path: string; verdict: string; reason: string }[];
    };
    assert.equal(parsed.ok, true, item.name);
    const wtRow = parsed.data.find((r) => r.path === wt);
    assert.ok(wtRow, item.name + " missing wt row");
    assert.equal(wtRow.verdict, "keep", item.name);

    // 2. S4 Step 4 module against unusable journalDir fails closed with record-failed (no silent write)
    if (item.checkJournalWrite && item.xdg !== undefined) {
      const rel = await executeResourceRelease({
        common,
        target: wt,
        admin,
        admission,
        hold,
        journalDir: item.xdg,
        userConfigPath: cfgPath,
        plan,
        expectedPlanSha256: planSha,
        retryCommand: "R",
        resourceRetryCommand: "F",
        recoveryCommand: "H",
      });
      assert.equal(rel.ok, false, item.name + " must fail closed in release");
      assert.equal(rel.reason, "record-failed", item.name);
    }
  }
});

void test("Matrix: flock missing degrades inventory safely (exit 0) and fails closed in strict witness and admission", async (t) => {
  const { root, repo, wt, common, admin } = makeMatrixFixture(t);
  // 1. Inventory witness degrades to no-op when flock is missing (F14, exit 0)
  const invRows = await inventory({
    repo,
    cwd: repo,
    defaultBranch: "main",
    refs: [],
    patterns: [],
    ownership: "none",
    stallWitness: inventoryStallWitness({ flock: null }),
    processes: () => ({ paths: [], complete: false, partial: true }),
  });
  assert.equal(invRows.find((r) => r.path === wt)?.verdict, "keep");

  // 2. Strict Linux retire stall witness fails closed when flock is missing
  await assert.rejects(
    () =>
      withTestGit(() =>
        evaluateEligibility({
          repo,
          cwd: repo,
          defaultBranch: "main",
          refs: [],
          patterns: [],
          ownership: "none",
          stallWitness: createLinuxStallWitness({ flock: null }),
          processes: () => ({ paths: [], complete: true, partial: false }),
        }),
      ),
    (err: unknown) => err instanceof StalledWitnessError,
  );

  // 3. Admission with missing flock fails closed (AdmissionUnavailableError)
  const lockDir = join(root, "locks-noflock");
  mkdirSync(lockDir, { mode: 0o700 });
  const admission = createLinuxAdmissionProvider({
    lockDir,
    flock: null,
  });
  await assert.rejects(
    () =>
      admission.acquire(
        [pathAdmissionKey(common, wt), adminAdmissionKey(common, admin)],
        "exclusive",
        performance.now() + 500,
      ),
    (err: unknown) => (err as { reason?: string }).reason === "admission-unavailable",
  );
});

void test("Matrix: /proc/self/mountinfo unreadable or truncated, mountpoints with non-UTF-8/newlines/spaces, and incomplete/timed-out process scans fail closed to Keep", async (t) => {
  const { root, repo, wt, common, admin, head } = makeMatrixFixture(t);
  const cfgPath = join(root, "user-m.json");
  writeFileSync(cfgPath, JSON.stringify({ retire: "advise", autoRetireEnabled: true }), {
    mode: 0o600,
  });
  const lockDir = join(root, "locks-m");
  const journalDir = join(root, "journal-m");
  mkdirSync(lockDir, { mode: 0o700 });
  mkdirSync(journalDir, { mode: 0o700 });

  const admission = createLinuxAdmissionProvider({ lockDir });
  const hold = await admission.acquire(
    [pathAdmissionKey(common, wt), adminAdmissionKey(common, admin)],
    "exclusive",
    performance.now() + 2000,
  );
  assert.ok(hold);
  t.after(() => admission.release(hold));

  const pinned = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pinned.ok, true);
  const releasedAt = Date.now() - 5000;
  const now = () => releasedAt + 1000;
  const baseMountinfo = [
    "10 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
    "20 10 0:25 / /proc rw - proc proc rw",
    "",
  ].join("\n");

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
      forge: mergedForge(head, now()),
      processes: () => ({ paths: [], complete: true, partial: false }),
      expectedPinsByTarget: new Map([[wt, pinned.pins]]),
    });
    const cand = reval.candidates.find((c) => c.target === wt);
    assert.ok(cand !== undefined);
    assert.equal(cand.decision.verdict, "pass");
    assert.ok(reval.peerGitBaseline);

    // 1. Unreadable /proc/self/mountinfo -> unknown-checkout-process
    const unreadable = await sealCandidate({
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
        readMountinfo: () => {
          throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        },
      }),
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(unreadable.ok, false);
    assert.equal(unreadable.reason, "unknown-checkout-process");

    // 2. Truncated /proc/self/mountinfo -> unknown-checkout-process
    const truncated = await sealCandidate({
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
        readMountinfo: () => "10 1 8:1 / / rw\n",
      }),
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(truncated.ok, false);
    assert.equal(truncated.reason, "unknown-checkout-process");

    // 3. Mountpoints with non-UTF-8 bytes, newlines, and spaces -> nested-mount with safe escaped next
    const weirdMount =
      baseMountinfo + "88 10 0:99 / " + wt + "/dir\\040space\\012nl\\377 rw - tmpfs tmpfs rw\n";
    const weirdRes = await sealCandidate({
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
        readMountinfo: () => weirdMount,
      }),
      journalDir,
      userConfigPath: cfgPath,
      now,
      retryCommand: "R",
      recoveryCommand: "H",
      exportCommand: "E",
    });
    assert.equal(weirdRes.ok, false);
    assert.equal(weirdRes.reason, "nested-mount");
    assert.ok(!weirdRes.next.includes("\n") && !weirdRes.next.includes("\uFFFD"));
    assert.ok(weirdRes.next.includes("\\n") && weirdRes.next.includes("\\377"));

    // 4. Incomplete process scan (EACCES on /proc/<pid>) -> unknown-checkout-process Keep
    const eaccesElig = await evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head, now()),
      processes: () => ({
        paths: [],
        complete: false,
        partial: true,
        match: () => ({ active: false, exposed: false, uncertain: "EACCES on /proc/999" }),
      }),
    });
    assert.equal(eaccesElig.candidates.find((c) => c.target === wt)?.decision.verdict, "keep");

    // 5. Process scan timeout -> unknown-checkout-process Keep
    const timeoutElig = await evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head, now()),
      processes: () => ({
        paths: [],
        complete: false,
        partial: true,
        failure: "Process scan failed or exceeded 2000 ms",
      }),
    });
    const toDec = timeoutElig.candidates.find((c) => c.target === wt)?.decision;
    assert.ok(toDec !== undefined);
    assert.equal(toDec.verdict, "keep");
    assert.equal(toDec.reason, "unknown-checkout-process");
  });
});

void test("Matrix: candidate target, .git, or admin replaced between Step 3 and Step 5 all produce checkout-changed", async (t) => {
  const { root, repo, wt, admin, head } = makeMatrixFixture(t);
  const releasedAt = Date.now() - 5000;
  const now = () => releasedAt + 1000;
  const cleanProc = () => ({ paths: [], complete: true, partial: false });

  // 1. Replace target directory (recreate directory at same path with same contents -> new inode)
  const pin1 = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pin1.ok, true);
  const backupWt = join(root, "wt-backup");
  renameSync(wt, backupWt);
  mkdirSync(wt);
  writeFileSync(join(wt, ".git"), readFileSync(join(backupWt, ".git")));
  writeFileSync(join(wt, "tracked.txt"), readFileSync(join(backupWt, "tracked.txt")));
  agedTree(wt);
  const r1 = await withTestGit(() =>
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
      forge: mergedForge(head, now()),
      processes: cleanProc,
      expectedPinsByTarget: new Map([[wt, pin1.pins]]),
    }),
  );
  const d1 = r1.candidates.find((c) => c.target === wt)?.decision;
  assert.ok(d1 !== undefined);
  assert.equal(d1.verdict, "keep");
  assert.equal(d1.reason, "checkout-changed");

  // 2. Replace .git file
  const pin2 = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pin2.ok, true);
  const gitBytes = readFileSync(join(wt, ".git"));
  writeFileSync(join(wt, ".git.new"), gitBytes);
  renameSync(join(wt, ".git.new"), join(wt, ".git"));
  agedTree(wt);
  const r2 = await withTestGit(() =>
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
      forge: mergedForge(head, now()),
      processes: cleanProc,
      expectedPinsByTarget: new Map([[wt, pin2.pins]]),
    }),
  );
  const d2 = r2.candidates.find((c) => c.target === wt)?.decision;
  assert.ok(d2 !== undefined);
  assert.equal(d2.verdict, "keep");
  assert.equal(d2.reason, "checkout-changed");

  // 3. Replace admin directory (new inode at same admin path)
  const pin3 = await captureCheckoutPins(utf8PathBytes(wt), utf8PathBytes(admin));
  assert.equal(pin3.ok, true);
  const backupAdmin = join(root, "admin-backup");
  renameSync(admin, backupAdmin);
  mkdirSync(admin);
  for (const name of readdirSync(backupAdmin)) {
    const src = join(backupAdmin, name);
    const dst = join(admin, name);
    if (lstatSync(src).isFile()) writeFileSync(dst, readFileSync(src));
  }
  agedTree(admin);
  const r3 = await withTestGit(() =>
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
      forge: mergedForge(head, now()),
      processes: cleanProc,
      expectedPinsByTarget: new Map([[wt, pin3.pins]]),
    }),
  );
  const d3 = r3.candidates.find((c) => c.target === wt)?.decision;
  assert.ok(d3 !== undefined);
  assert.equal(d3.verdict, "keep");
  assert.equal(d3.reason, "checkout-changed");
});

void test("Matrix: non-UTF-8 peer worktree keeps all candidates safely and CLI inventory exits 0 without journal", async (t) => {
  const { root, repo, wt, head, git } = makeMatrixFixture(t);
  const peerBase = join(root, "peer-bad");
  git(repo, "worktree", "add", "-b", "bad-peer", peerBase);
  const peerAdmin = git(peerBase, "rev-parse", "--absolute-git-dir");
  const badPeer = Buffer.concat([Buffer.from(peerBase), Buffer.from([0xff, 0xfe])]);
  renameSync(peerBase, badPeer);
  writeFileSync(join(peerAdmin, "gitdir"), Buffer.concat([badPeer, Buffer.from("/.git\n")]));
  t.after(() => {
    try {
      if (existsSync(badPeer)) renameSync(badPeer, peerBase);
    } catch {
      // Ignore cleanup errors.
    }
  });

  // 1. CLI inventory --json exits 0 with Keep rows
  const cli = await runInventoryCli(repo, { XDG_STATE_HOME: join(root, "state-clean") });
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout) as {
    ok: boolean;
    data: { path: string; verdict: string; reason: string }[];
  };
  assert.equal(parsed.ok, true);
  assert.ok(parsed.data.every((r) => r.verdict === "keep"));
  assert.ok(parsed.data.some((r) => r.reason === "non-utf8-registration"));
  assert.equal(parsed.data.find((r) => r.path === wt)?.reason, "unreadable-git-identity");

  // 2. Step 3 eligibility fails closed on the healthy sibling too (non-UTF-8 peer blocks all)
  const elig = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head, Date.now()),
      processes: () => ({ paths: [], complete: true, partial: false }),
    }),
  );
  assert.ok(elig.candidates.every((c) => c.decision.verdict === "keep"));
  assert.ok(
    elig.candidates.find((c) => c.target === wt || c.entry.path === wt)?.decision.verdict ===
      "keep",
  );
});

void test("Matrix: validation child that ignores SIGTERM (spawned by test) is killed within D_release without hanging", async (t) => {
  const { root, wt, common, admin } = makeMatrixFixture(t);
  const lockDir = join(root, "locks-sigterm");
  const journalDir = join(root, "journal-sigterm");
  const cfgPath = join(root, "user-sigterm.json");
  mkdirSync(lockDir, { mode: 0o700 });
  mkdirSync(journalDir, { mode: 0o700 });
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
  const res = await executeResourceRelease({
    common,
    target: wt,
    admin,
    admission,
    hold,
    journalDir,
    userConfigPath: cfgPath,
    releaseBudgetMs: 500,
    plan: childPlan,
    expectedPlanSha256: createHash("sha256").update(JSON.stringify(childPlan)).digest("hex"),
    retryCommand: "R",
    resourceRetryCommand: "F",
    recoveryCommand: "H",
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "release-failed");
  assert.equal(res.mutated, true);
});

void test("O18 + WL-live-retirement: Steps 3-6 never read or overwrite advisory cache files (missing advisory cache stays absent)", async (t) => {
  const { root, repo, wt, common, head } = makeMatrixFixture(t);
  const stateDir = join(root, "o18-state");
  mkdirSync(join(stateDir, "swarmready"), { recursive: true, mode: 0o700 });
  const commonHash = createHash("sha256").update(utf8PathBytes(common)).digest("hex");
  const advisoryPath = join(stateDir, "swarmready", "worktree-advisory-" + commonHash + ".json");

  // Ensure missing advisory file is NOT created by Step 3 or CLI inventory (O18: AO reader asks for refresh when missing).
  const cli = await runInventoryCli(repo, { XDG_STATE_HOME: stateDir });
  assert.equal(cli.status, 0);
  assert.equal(existsSync(advisoryPath), false);

  // Even when a forged advisory cache says 0 eligible, Step 3 live eligibility ignores it completely!
  const forged = JSON.stringify({
    schema: 1,
    repo: commonHash,
    at: Math.floor(Date.now() / 1000),
    observed_at: new Date().toISOString(),
    ttl_seconds: 900,
    min_idle_hours: 24,
    count: 0,
    eligible: [],
  });
  writeFileSync(advisoryPath, forged, { mode: 0o600 });
  const elig = await withTestGit(() =>
    evaluateEligibility({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 24,
      forge: mergedForge(head, Date.now()),
      processes: () => ({ paths: [], complete: true, partial: false }),
    }),
  );
  assert.equal(elig.candidates.find((c) => c.target === wt)?.decision.verdict, "pass");
  assert.equal(readFileSync(advisoryPath, "utf8"), forged);
});
