import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";

import { childProcess, execFileSync } from "../test/worktree-process.ts";
import { runtimeProgram } from "./git-program.ts";
import { flockFd, resolveFlock } from "./git.ts";
import { inventory } from "./inventory.ts";
import { isTmpPath } from "./lock-dir.ts";
import { noopStallWitness, type StallWitnessProvider } from "./platform.ts";
import {
  configWitnessScope,
  createLinuxStallWitness,
  discoverWitnessScope,
  inventoryStallWitness,
  parseProcStat,
  pathWitnessScope,
  processGroupDStatePids,
  procWitnessScope,
  repoWitnessScope,
  resolveInventoryStallWitness,
  StalledWitnessError,
} from "./stall-witness.ts";
import { closeInherited, superviseProcess } from "./supervise-process.ts";

function nonTmpRoot(): string {
  const candidates = [process.env.RUNNER_TEMP, tmpdir(), "/var/tmp", homedir()];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === "") continue;
    try {
      const real = realpathSync(candidate);
      if (!isTmpPath(real)) return real;
    } catch {
      // Try next candidate.
    }
  }
  throw new Error("No writable local directory outside /tmp available for witness tests.");
}

function makeWitnessDir(t: TestContext, prefix = "sr-witness-"): string {
  const root = mkdtempSync(join(nonTmpRoot(), prefix));
  const dir = join(root, "witness");
  mkdirSync(dir, { mode: 0o700 });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return dir;
}

// Spawn a child in its own process group holding LOCK_EX on lockPath until stopped.
async function spawnWitnessHolder(
  t: TestContext,
  lockPath: string,
): Promise<{ pid: number; stop: () => Promise<void> }> {
  const script = `
    const fs = require("node:fs");
    const cp = require("node:child_process");
    const [lockPath] = process.argv.slice(1);
    const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
    const r = cp.spawnSync("/usr/bin/flock", ["-n", "1"], { stdio: ["ignore", fd, "ignore"] });
    if (r.status !== 0) process.exit(2);
    process.stdout.write("ready\\n");
    process.stdin.resume();
    process.stdin.on("end", () => { fs.closeSync(fd); process.exit(0); });
  `;
  const child = childProcess.spawn(process.execPath, ["-e", script, lockPath], {
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once("exit", () => resolve());
    });
    try {
      child.stdin.end();
    } catch {
      // Ignore closed stdin.
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already exited child.
      }
    }, 200);
    await exited;
    clearTimeout(timer);
  };
  t.after(stop);
  await new Promise<void>((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes("ready\n")) resolve();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString();
    });
    child.once("exit", (code) => {
      if (!out.includes("ready\n"))
        reject(new Error("Witness holder exited early (" + String(code) + "): " + err));
    });
  });
  assert.ok(child.pid !== undefined);
  return { pid: child.pid, stop };
}

function makeGitRepo(t: TestContext): { repo: string; common: string; linked: string } {
  const dir = mkdtempSync(join(nonTmpRoot(), "sr-repo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repoDir = join(dir, "main");
  const linkedDir = join(dir, "linked");
  mkdirSync(repoDir, { mode: 0o700 });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => execFileSync("git", ["-C", repoDir, ...args], { env });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "-qm",
    "init",
    "--allow-empty",
  );
  git("worktree", "add", "-q", "--detach", linkedDir);
  const real = realpathSync(repoDir);
  return { repo: real, common: join(real, ".git"), linked: realpathSync(linkedDir) };
}

void test("parseProcStat handles spaces and parentheses in comm and extracts state and pgrp", () => {
  assert.deepEqual(parseProcStat("1234 (git (worktree) helper) D 100 1234 100 0 -1 4194304\n"), {
    state: "D",
    ppid: 100,
    pgrp: 1234,
  });
  assert.deepEqual(parseProcStat("5678 (node) S 1 5678 5678 0 -1\n"), {
    state: "S",
    ppid: 1,
    pgrp: 5678,
  });
  assert.equal(parseProcStat("malformed"), undefined);
});

void test("processGroupDStatePids detects D-state leaders and threads while ignoring R/S/Z", (t) => {
  const proc = mkdtempSync(join(nonTmpRoot(), "sr-proc-"));
  t.after(() => rmSync(proc, { recursive: true, force: true }));

  // Group 4200: leader 4200 in S, worker thread 4205 in D.
  mkdirSync(join(proc, "4200", "task", "4200"), { recursive: true });
  mkdirSync(join(proc, "4200", "task", "4205"), { recursive: true });
  writeFileSync(join(proc, "4200", "stat"), "4200 (node) S 1 4200 4200 0 -1\n");
  writeFileSync(join(proc, "4200", "task", "4200", "stat"), "4200 (node) S 1 4200 4200 0 -1\n");
  writeFileSync(
    join(proc, "4200", "task", "4205", "stat"),
    "4205 (uv-worker) D 1 4200 4200 0 -1\n",
  );

  // Group 4300: healthy large-heap process in R and zombie child in Z.
  mkdirSync(join(proc, "4300", "task", "4300"), { recursive: true });
  mkdirSync(join(proc, "4301", "task", "4301"), { recursive: true });
  writeFileSync(join(proc, "4300", "stat"), "4300 (python3) R 1 4300 4300 0 -1\n");
  writeFileSync(join(proc, "4300", "task", "4300", "stat"), "4300 (python3) R 1 4300 4300 0 -1\n");
  writeFileSync(join(proc, "4301", "stat"), "4301 (child) Z 4300 4300 4300 0 -1\n");

  assert.deepEqual(processGroupDStatePids(4200, proc), [4205]);
  assert.deepEqual(processGroupDStatePids(4300, proc), []);
});

void test(
  "WL-stalled-fuse B8: 7 concurrent healthy helpers and cleanup burst produce zero false stalls and never take LOCK_EX",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const dir = makeWitnessDir(t);
    const scopeA = repoWitnessScope("/repos/a/.git");
    const modes: string[] = [];
    const witness = createLinuxStallWitness({
      witnessDir: dir,
      flockRunner: async (program, fd, mode) => {
        modes.push(mode);
        return flockFd(program, fd, mode);
      },
    });

    // 7 concurrent healthy helpers under superviseProcess in the same repo scope.
    const outputs = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        witness.wrapHelper(scopeA, () =>
          superviseProcess(
            runtimeProgram(),
            ["-e", "setTimeout(() => process.stdout.write('ok-" + String(i) + "'), 25)"],
            2000,
            false,
          ),
        ),
      ),
    );
    assert.deepEqual(
      outputs.map((buf) => buf?.toString()),
      ["ok-0", "ok-1", "ok-2", "ok-3", "ok-4", "ok-5", "ok-6"],
    );
    assert.deepEqual(readdirSync(dir), []);

    // Cleanup burst: dead stalled-* file probed concurrently by 7 scanners.
    for (let trial = 0; trial < 10; trial++) {
      writeFileSync(join(dir, "stalled-" + scopeA + "-999-" + String(trial) + "-dead.lock"), "", {
        mode: 0o600,
      });
      const states = await Promise.all(
        Array.from({ length: 7 }, () => witness.probeStalled(scopeA)),
      );
      assert.ok(
        states.every((s) => s === "clear"),
        "zero false stalls on cleanup burst",
      );
      assert.deepEqual(readdirSync(dir), [], "dead stalled file removed");
    }

    // B8/O11: probes and cleanup NEVER take LOCK_EX.
    assert.ok(modes.length > 0);
    assert.ok(
      modes.every((mode) => mode === "shared"),
      "Expected only shared flock probes, saw: " + modes.join(","),
    );
  },
);

void test(
  "WL-stalled-fuse B8: healthy helper killed at deadline releases within 200 ms grace and leaves zero stalled-* files",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const dir = makeWitnessDir(t);
    const scopeA = repoWitnessScope("/repos/healthy-timeout/.git");
    const witness = createLinuxStallWitness({ witnessDir: dir });

    const output = await witness.wrapHelper(scopeA, () =>
      superviseProcess(runtimeProgram(), ["-e", "setInterval(() => {}, 1000)"], 100, false),
    );
    assert.equal(output, undefined);
    assert.equal(await witness.probeStalled(scopeA), "clear");
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.startsWith("stalled-")),
      [],
    );
  },
);

void test(
  "F32: GC promotes busy active-* file older than helper cap + grace (crashed parent) to stalled-* and blocks next helper",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const dir = makeWitnessDir(t);
    const scopeA = repoWitnessScope("/repos/crashed-parent/.git");
    const scopeB = repoWitnessScope("/repos/healthy-peer/.git");

    // 1. Crashed parent: live holder keeps active-* busy, mtime aged > 10 s.
    const oldBusyName = "active-" + scopeA + "-4242-1-a1b2c3d4.lock";
    const oldBusyPath = join(dir, oldBusyName);
    const holder = await spawnWitnessHolder(t, oldBusyPath);
    const elevenSecondsAgo = (Date.now() - 11_000) / 1000;
    utimesSync(oldBusyPath, elevenSecondsAgo, elevenSecondsAgo);

    // 2. Young busy active-* (< 10 s) must NOT be promoted.
    const youngBusyName = "active-" + scopeB + "-4242-2-b2c3d4e5.lock";
    const youngBusyPath = join(dir, youngBusyName);
    const youngHolder = await spawnWitnessHolder(t, youngBusyPath);

    // 3. Free active-* aged 15 s (past helper cap + grace) is unlinked on the same pass (N3).
    const freeOldName = "active-" + scopeA + "-4242-3-c3d4e5f6.lock";
    const freeOldPath = join(dir, freeOldName);
    writeFileSync(freeOldPath, "", { mode: 0o600 });
    const fifteenSecondsAgo = (Date.now() - 15_000) / 1000;
    utimesSync(freeOldPath, fifteenSecondsAgo, fifteenSecondsAgo);

    const witness = createLinuxStallWitness({ witnessDir: dir });
    const gc = await witness.gcStaleActiveDetail("*");
    assert.equal(gc.promoted, 1);
    assert.equal(gc.unlinked, 1);

    const expectedStalled = join(dir, "stalled-" + scopeA + "-4242-1-a1b2c3d4.lock");
    assert.equal(existsSync(oldBusyPath), false);
    assert.equal(existsSync(expectedStalled), true);
    assert.equal(existsSync(youngBusyPath), true);
    assert.equal(existsSync(freeOldPath), false);

    // Repo A is now blocked; Repo B remains clear (F14 isolation).
    const detailA = await witness.probeStalledDetail(scopeA);
    assert.equal(detailA.state, "stalled");
    assert.equal(detailA.witnessPath, expectedStalled);
    assert.match(detailA.diagnostic ?? "", /fuser -v /u);
    assert.match(
      detailA.diagnostic ?? "",
      new RegExp("ps -o pid,stat,wchan -p .*" + String(holder.pid), "u"),
    );
    assert.equal(await witness.probeStalled(scopeB), "clear");

    // Next wrapHelper on repo A fails immediately WITHOUT launching the callback.
    let ran = false;
    await assert.rejects(
      () =>
        witness.wrapHelper(scopeA, () => {
          ran = true;
          return Promise.resolve("should-not-run");
        }),
      (error: unknown) => error instanceof StalledWitnessError && error.scope === scopeA,
    );
    assert.equal(ran, false);

    // Once the stalled holder exits, the next probe cleans up stalled-* and clears.
    await holder.stop();
    await youngHolder.stop();
    assert.equal(await witness.probeStalled(scopeA), "clear");
    assert.equal(existsSync(expectedStalled), false);
  },
);

void test(
  "F33: handleActiveTimeout renames busy active-* ONLY when a process-group member is in state D",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const dir = makeWitnessDir(t);
    const scopeA = repoWitnessScope("/repos/f33-heap/.git");

    // Case 1: Live healthy helper still holds lock past 200 ms (simulating 16 GiB exit_mm)
    // in state S/R (NOT state D) -> inspected via real /proc, must NOT rename to stalled-*.
    const heapFile = join(dir, "active-" + scopeA + "-5001-1-11112222.lock");
    const healthyLate = await spawnWitnessHolder(t, heapFile);
    const realProcWitness = createLinuxStallWitness({
      witnessDir: dir,
      graceMs: 30,
      pollMs: 10,
    });
    const nonDOutcome = await realProcWitness.handleActiveTimeout(
      scopeA,
      heapFile,
      healthyLate.pid,
    );
    assert.equal(nonDOutcome.action, "kept-active");
    assert.equal(existsSync(heapFile), true, "active-* kept unrenamed while non-D");
    assert.equal(await realProcWitness.probeStalled(scopeA), "clear", "zero false stall");
    await healthyLate.stop();
    rmSync(heapFile, { force: true });

    // Case 2: Live holder with a process-group member genuinely in state 'D' ->
    // handleActiveTimeout renames active-* -> stalled-* and probeStalled reports "stalled".
    const dFile = join(dir, "active-" + scopeA + "-5002-2-33334444.lock");
    const dHolder = await spawnWitnessHolder(t, dFile);
    const dStateWitness = createLinuxStallWitness({
      witnessDir: dir,
      graceMs: 30,
      pollMs: 10,
      dStatePidsForGroup: (pgid) => (pgid === dHolder.pid ? [dHolder.pid] : []),
    });
    const dOutcome = await dStateWitness.handleActiveTimeout(scopeA, dFile, dHolder.pid);
    assert.equal(dOutcome.action, "renamed");
    assert.equal(dOutcome.stalledPath, join(dir, "stalled-" + scopeA + "-5002-2-33334444.lock"));
    assert.deepEqual(dOutcome.dPids, [dHolder.pid]);
    assert.equal(existsSync(dOutcome.stalledPath), true);
    assert.equal(existsSync(dFile), false);
    assert.equal(await dStateWitness.probeStalled(scopeA), "stalled");
    await dHolder.stop();
    assert.equal(await dStateWitness.probeStalled(scopeA), "clear");
  },
);

void test(
  "F34: pre-common scopes are distinct and inventory records path, discover, config, repo and proc-global scopes",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { repo, common } = makeGitRepo(t);
    const cfgDir = mkdtempSync(join(nonTmpRoot(), "sr-cfg-"));
    t.after(() => rmSync(cfgDir, { recursive: true, force: true }));
    const ownershipFile = join(cfgDir, "ownership.json");
    writeFileSync(ownershipFile, "{}");

    // Pre-common discovery scopes isolate repo A from repo B.
    assert.notEqual(discoverWitnessScope("/repos/a"), discoverWitnessScope("/repos/b"));
    assert.match(discoverWitnessScope("/repos/a"), /^discover-[0-9a-f]{64}$/u);
    assert.match(configWitnessScope(ownershipFile), /^config-[0-9a-f]{64}$/u);
    assert.match(pathWitnessScope("/usr/bin:/bin"), /^path-[0-9a-f]{64}$/u);
    assert.match(repoWitnessScope(common), /^repo-[0-9a-f]{64}$/u);
    assert.equal(procWitnessScope, "proc-global");

    const seen: string[] = [];
    const recorder: StallWitnessProvider = {
      probeStalled: () => Promise.resolve("clear"),
      wrapHelper: (scope, run) => {
        seen.push(scope);
        return run();
      },
      handleTimeout: () => Promise.resolve(),
      gcStaleActive: () => Promise.resolve(),
    };

    const rows = await inventory({
      repo,
      cwd: repo,
      defaultBranch: "main",
      ownership: ownershipFile,
      refs: [],
      patterns: [],
      stallWitness: recorder,
    });
    assert.equal(rows.length, 2);
    assert.ok(seen.includes(pathWitnessScope(process.env.PATH ?? "")), "expected path scope");
    assert.ok(seen.includes(discoverWitnessScope(repo)), "expected discover scope");
    assert.ok(seen.includes(configWitnessScope(ownershipFile)), "expected config scope");
    assert.ok(seen.includes(repoWitnessScope(common)), "expected repo scope");
    assert.ok(seen.includes(procWitnessScope), "expected proc-global scope");
  },
);

void test(
  "F34: inventory degrades to noopStallWitness on macOS, missing flock, wrong owner/mode, symlink, /tmp and NFS",
  { skip: process.platform !== "linux" },
  async (t) => {
    const dir = makeWitnessDir(t);

    // 1. Non-Linux platform (macOS).
    const mac = resolveInventoryStallWitness({ platform: "darwin", witnessDir: dir });
    assert.equal(mac.degraded, true);
    assert.equal(mac.provider, noopStallWitness);

    // 2. Missing flock.
    const noFlock = resolveInventoryStallWitness({ witnessDir: dir, flock: null });
    assert.equal(noFlock.degraded, true);
    assert.equal(noFlock.reason, "flock-missing");
    assert.equal(noFlock.provider, noopStallWitness);

    // 3. Unset state directory (no XDG_STATE_HOME or HOME).
    const unset = resolveInventoryStallWitness({ env: { AGENT_EVIDENCE_ROOT_WITHIN: dir } });
    assert.equal(unset.degraded, true);
    assert.equal(unset.reason, "witness-dir-unset");
    assert.equal(unset.provider, noopStallWitness);

    // 4. Wrong owner.
    const wrongOwner = resolveInventoryStallWitness({
      witnessDir: dir,
      dirCheck: { euid: () => (process.getuid?.() ?? 1000) + 1 },
    });
    assert.equal(wrongOwner.degraded, true);
    assert.equal(wrongOwner.reason, "witness-dir-owner");
    assert.equal(wrongOwner.provider, noopStallWitness);

    // 5. Wrong mode (0755).
    chmodSync(dir, 0o755);
    const wrongMode = resolveInventoryStallWitness({ witnessDir: dir });
    assert.equal(wrongMode.degraded, true);
    assert.equal(wrongMode.reason, "witness-dir-mode");
    assert.equal(wrongMode.provider, noopStallWitness);
    chmodSync(dir, 0o700);

    // 6. Symlink witness dir.
    const sym = join(dir, "sym-witness");
    const target = join(dir, "real-witness");
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, sym);
    const symRes = resolveInventoryStallWitness({ witnessDir: sym });
    assert.equal(symRes.degraded, true);
    assert.equal(symRes.reason, "witness-dir-symlink");
    assert.equal(symRes.provider, noopStallWitness);

    // 7. /tmp witness dir.
    const tmpRes = resolveInventoryStallWitness({ witnessDir: "/tmp/sr-witness-bad" });
    assert.equal(tmpRes.degraded, true);
    assert.equal(tmpRes.reason, "witness-dir-tmp");
    assert.equal(tmpRes.provider, noopStallWitness);

    // 8. NFS witness dir.
    const nfsRes = resolveInventoryStallWitness({
      witnessDir: dir,
      dirCheck: {
        readFdinfo: () => "pos:\t0\nflags:\t02000000\nmnt_id:\t77\n",
        readMountinfo: () => "77 1 0:50 / /mnt/nfs rw - nfs4 fileserver:/state rw\n",
      },
    });
    assert.equal(nfsRes.degraded, true);
    assert.equal(nfsRes.reason, "witness-dir-filesystem");
    assert.equal(nfsRes.provider, noopStallWitness);

    // 9. Valid directory + flock activates real Linux witness.
    if (resolveFlock() !== undefined) {
      const okRes = resolveInventoryStallWitness({ witnessDir: target });
      assert.equal(okRes.degraded, false);
      assert.notEqual(okRes.provider, noopStallWitness);
    }

    // End-to-end: inventory still succeeds when witness dir is bad (wrong mode -> degraded no-op).
    const { repo } = makeGitRepo(t);
    chmodSync(dir, 0o755);
    const rows = await inventory({
      repo,
      cwd: repo,
      ownership: "none",
      refs: [],
      patterns: [],
      stallWitness: inventoryStallWitness({ witnessDir: dir }),
    });
    chmodSync(dir, 0o700);
    const [first] = rows;
    assert.ok(first);
    assert.equal(rows.length, 2);
    assert.equal(first.verdict, "keep");
    assert.equal(first.reason, "primary-checkout");
  },
);

void test(
  "inventory with stalled repo A fails repo A with inspection-timeout while repo B inspects normally (F14)",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const dir = makeWitnessDir(t);
    const repoA = makeGitRepo(t);
    const repoB = makeGitRepo(t);
    const scopeA = repoWitnessScope(repoA.common);
    const stalledFile = join(dir, "stalled-" + scopeA + "-7777-1-deadbeef.lock");
    const holder = await spawnWitnessHolder(t, stalledFile);

    const witness = inventoryStallWitness({ witnessDir: dir });

    // Repo A: immediately kept with inspection-timeout without launching repo helpers.
    const rowsA = await inventory({
      repo: repoA.repo,
      cwd: repoA.repo,
      defaultBranch: "main",
      ownership: "none",
      refs: [],
      patterns: [],
      stallWitness: witness,
    });
    assert.equal(rowsA.length, 2);
    assert.ok(rowsA.every((row) => row.reason === "inspection-timeout"));

    // Repo B: unaffected and reports normal verdicts.
    const rowsB = await inventory({
      repo: repoB.repo,
      cwd: repoB.repo,
      defaultBranch: "main",
      ownership: "none",
      refs: [],
      patterns: [],
      stallWitness: witness,
    });
    const [primaryB] = rowsB;
    assert.ok(primaryB);
    assert.equal(rowsB.length, 2);
    assert.equal(primaryB.reason, "primary-checkout");

    // Stalled proc-global witness blocks checkout-process gate on linked checkout without spawning scanner.
    const procStalled = join(dir, "stalled-" + procWitnessScope + "-7777-3-bead0002.lock");
    const procHolder = await spawnWitnessHolder(t, procStalled);
    const rowsProcStalled = await inventory({
      repo: repoB.repo,
      cwd: repoB.repo,
      defaultBranch: "main",
      ownership: "none",
      refs: [],
      patterns: [],
      stallWitness: witness,
    });
    const linkedRow = rowsProcStalled.find((row) => row.path === repoB.linked);
    assert.ok(linkedRow);
    assert.equal(linkedRow.reason, "unknown-checkout-process");
    assert.match(linkedRow.next, /Process scan blocked by stalled witness/u);
    await procHolder.stop();

    // Stalled discovery scope for repo A fails discovery immediately with WORKTREE_DISCOVERY.
    const discoverStalled = join(
      dir,
      "stalled-" + discoverWitnessScope(repoA.repo) + "-7777-2-cafe0001.lock",
    );
    const discoverHolder = await spawnWitnessHolder(t, discoverStalled);
    await assert.rejects(
      () =>
        inventory({
          repo: repoA.repo,
          cwd: repoA.repo,
          ownership: "none",
          refs: [],
          patterns: [],
          stallWitness: witness,
        }),
      { code: "WORKTREE_DISCOVERY" },
    );

    await discoverHolder.stop();
    await holder.stop();
  },
);

void test(
  "B1: sameInode refuses to unlink or rename a replacement file (new inode) at the same witness path",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const dir = makeWitnessDir(t);
    const scopeA = repoWitnessScope("/repos/b1-same-inode/.git");

    // Case A: probeStalled -> unlinkIfSame must not unlink a recreated inode.
    const stalledPath = join(dir, "stalled-" + scopeA + "-999-1-swap.lock");
    writeFileSync(stalledPath, "original", { mode: 0o600 });
    let swappedStalled = false;
    let replacementIno = 0n;
    const probeWitness = createLinuxStallWitness({
      witnessDir: dir,
      flockRunner: async (program, fd, mode) => {
        const outcome = await flockFd(program, fd, mode);
        if (!swappedStalled && outcome === "ok") {
          swappedStalled = true;
          unlinkSync(stalledPath);
          writeFileSync(stalledPath, "replacement", { mode: 0o600 });
          replacementIno = lstatSync(stalledPath, { bigint: true }).ino;
        }
        return outcome;
      },
    });
    assert.equal(await probeWitness.probeStalled(scopeA), "clear");
    assert.equal(swappedStalled, true);
    assert.equal(existsSync(stalledPath), true, "replacement inode must not be unlinked");
    assert.equal(lstatSync(stalledPath, { bigint: true }).ino, replacementIno);
    assert.equal(readFileSync(stalledPath, "utf8"), "replacement");
    unlinkSync(stalledPath);

    // Case B: gcStaleActiveDetail (F32) -> sameInode must not rename a recreated inode.
    const activeName = "active-" + scopeA + "-999-2-swap.lock";
    const activePath = join(dir, activeName);
    const expectedStalled = join(dir, "stalled-" + scopeA + "-999-2-swap.lock");
    const holder = await spawnWitnessHolder(t, activePath);
    const elevenSecondsAgo = (Date.now() - 11_000) / 1000;
    utimesSync(activePath, elevenSecondsAgo, elevenSecondsAgo);

    let swappedActive = false;
    let freshActiveIno = 0n;
    const gcWitness = createLinuxStallWitness({
      witnessDir: dir,
      flockRunner: async (program, fd, mode) => {
        const outcome = await flockFd(program, fd, mode);
        if (!swappedActive && outcome === "busy") {
          swappedActive = true;
          unlinkSync(activePath);
          writeFileSync(activePath, "fresh-active", { mode: 0o600 });
          freshActiveIno = lstatSync(activePath, { bigint: true }).ino;
        }
        return outcome;
      },
    });
    const gc = await gcWitness.gcStaleActiveDetail(scopeA);
    assert.equal(swappedActive, true);
    assert.equal(gc.promoted, 0, "replacement inode must not be renamed to stalled-*");
    assert.equal(existsSync(activePath), true);
    assert.equal(lstatSync(activePath, { bigint: true }).ino, freshActiveIno);
    assert.equal(readFileSync(activePath, "utf8"), "fresh-active");
    assert.equal(existsSync(expectedStalled), false);
    await holder.stop();
  },
);

void test(
  "F2: ownership claim validation and adapter lookup never inherit pathWitnessScope, isolating repo A from repo B",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const dir = makeWitnessDir(t);
    const repoA = makeGitRepo(t);
    const repoB = makeGitRepo(t);
    const cfgDir = mkdtempSync(join(nonTmpRoot(), "sr-f2-cfg-"));
    t.after(() => rmSync(cfgDir, { recursive: true, force: true }));

    // Snapshot with a real path claim belonging to repo A.
    const nowMs = Date.now();
    const snapshotPath = join(cfgDir, "snapshot-a.json");
    writeFileSync(
      snapshotPath,
      JSON.stringify({
        repo: "test/repo-a",
        complete: true,
        observed_at: new Date(nowMs - 1000).toISOString(),
        valid_until: new Date(nowMs + 60_000).toISOString(),
        sources: [{ id: "s1", status: "ok" }],
        claims: [{ owner_ref: "agent-1", state: "active", path: repoA.linked }],
      }),
    );
    const configFile = join(cfgDir, "ownership-a.json");
    writeFileSync(
      configFile,
      JSON.stringify({
        repo: "test/repo-a",
        requiredSources: ["s1"],
        maxAgeMs: 60_000,
        file: snapshotPath,
      }),
    );

    // 1. Track every active witness file created during inventory of repo A:
    //    only withGitSelection's git lookup may use pathWitnessScope(PATH);
    //    validClaim's outside("real", claimPath) must use repoWitnessScope(repoA.common).
    const pathScope = pathWitnessScope(process.env.PATH ?? "");
    const repoAScope = repoWitnessScope(repoA.common);
    const seenScopes: string[] = [];
    const activeFiles: string[] = [];
    const realWitness = createLinuxStallWitness({
      witnessDir: dir,
      degradeOnError: true,
      flockRunner: async (program, fd, mode) => {
        try {
          activeFiles.push(basename(readlinkSync("/proc/self/fd/" + String(fd))));
        } catch {
          // Ignore unreadable descriptor.
        }
        return flockFd(program, fd, mode);
      },
    });
    const spyWitness: StallWitnessProvider = {
      probeStalled: (scope) => realWitness.probeStalled(scope),
      handleTimeout: (scope) => realWitness.handleTimeout(scope),
      gcStaleActive: (scope) => realWitness.gcStaleActive(scope),
      wrapHelper: (scope, run) => {
        seenScopes.push(scope);
        return realWitness.wrapHelper(scope, run);
      },
    };

    const rowsClean = await inventory({
      repo: repoA.repo,
      cwd: repoA.repo,
      defaultBranch: "main",
      ownership: configFile,
      refs: [],
      patterns: [],
      stallWitness: spyWitness,
    });
    const linkedClean = rowsClean.find((row) => row.path === repoA.linked);
    assert.ok(linkedClean);
    assert.equal(linkedClean.ownership, "snapshot");
    assert.equal(seenScopes.filter((s) => s === pathScope).length, 1);
    assert.equal(
      activeFiles.filter((name) => name.startsWith("active-" + pathScope + "-")).length,
      1,
      "only withGitSelection's git lookup may create an active-path-* witness file",
    );
    assert.ok(
      seenScopes.filter((s) => s === repoAScope).length >= 2,
      "repoAScope should wrap both validClaim and repo inspection",
    );

    // 2. Also verify adapter command lookup does NOT run under pathWitnessScope.
    const adapterScript = join(cfgDir, "adapter-a.sh");
    writeFileSync(adapterScript, "#!/bin/sh\ncat " + JSON.stringify(snapshotPath) + "\n", {
      mode: 0o700,
    });
    const adapterConfig = join(cfgDir, "ownership-adapter-a.json");
    writeFileSync(
      adapterConfig,
      JSON.stringify({
        repo: "test/repo-a",
        requiredSources: ["s1"],
        maxAgeMs: 60_000,
        command: [adapterScript],
        timeoutMs: 2000,
      }),
    );
    const adapterScopes: string[] = [];
    const adapterSpy: StallWitnessProvider = {
      probeStalled: (scope) => realWitness.probeStalled(scope),
      handleTimeout: (scope) => realWitness.handleTimeout(scope),
      gcStaleActive: (scope) => realWitness.gcStaleActive(scope),
      wrapHelper: (scope, run) => {
        adapterScopes.push(scope);
        return realWitness.wrapHelper(scope, run);
      },
    };
    const rowsAdapter = await inventory({
      repo: repoA.repo,
      cwd: repoA.repo,
      defaultBranch: "main",
      ownership: adapterConfig,
      refs: [],
      patterns: [],
      stallWitness: adapterSpy,
    });
    assert.equal(rowsAdapter.find((row) => row.path === repoA.linked)?.ownership, "snapshot");
    assert.ok(adapterScopes.includes(configWitnessScope(adapterScript)));

    // 3. Simulate a stalled claim path for repo A: repo A's claim validation
    //    hits the repo-A stall witness (never creating stalled-path-*), while
    //    unrelated repo B still runs inventory cleanly (no WORKTREE_DISCOVERY).
    const stalledRepoA = join(dir, "stalled-" + repoAScope + "-8888-1-f2aabbcc.lock");
    const holderA = await spawnWitnessHolder(t, stalledRepoA);

    const rowsA = await inventory({
      repo: repoA.repo,
      cwd: repoA.repo,
      defaultBranch: "main",
      ownership: configFile,
      refs: [],
      patterns: [],
      stallWitness: realWitness,
    });
    assert.equal(rowsA.length, 2);
    assert.ok(rowsA.every((row) => row.ownership === "unknown"));
    assert.ok(rowsA.every((row) => row.reason === "inspection-timeout"));
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.startsWith("stalled-path-")),
      [],
      "stalled repo A claim must never promote stalled-path-*",
    );

    const rowsB = await inventory({
      repo: repoB.repo,
      cwd: repoB.repo,
      defaultBranch: "main",
      ownership: "none",
      refs: [],
      patterns: [],
      stallWitness: realWitness,
    });
    assert.equal(rowsB.length, 2);
    assert.equal(rowsB[0]?.reason, "primary-checkout");

    await holderA.stop();
  },
);

void test("closeInherited preserves the witness lock descriptor while closing other inherited FDs", () => {
  const flags: Record<string, string> = {
    "3": "pos:\t0\nflags:\t0100000\n",
    "4": "pos:\t0\nflags:\t0100000\n",
    "5": "pos:\t0\nflags:\t02000002\n",
  };
  const targets: Record<string, string> = {
    "3": "pipe:[12345]",
    "4": "/state/witness/active-proc-global-1-1-abcd.lock",
  };
  const closed: number[] = [];
  closeInherited(
    {
      list: () => ["0", "1", "2", "3", "4", "5"],
      flags: (fd) => flags[String(fd)] ?? "",
      close: (fd) => closed.push(fd),
      target: (fd) => targets[String(fd)],
    },
    "/state/witness/active-proc-global-1-1-abcd.lock",
  );
  assert.deepEqual(closed, [3]);
});

void test(
  "#623: witness directory case table (resolveInventoryStallWitness, inventory, CLI worktree inventory --json)",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { repo } = makeGitRepo(t);
    const root = mkdtempSync(join(nonTmpRoot(), "sr-623-witness-"));
    const restoreModes: string[] = [];
    t.after(() => {
      for (const dir of restoreModes) {
        try {
          chmodSync(dir, 0o700);
        } catch {
          // Ignore already removed directories.
        }
      }
      rmSync(root, { recursive: true, force: true });
    });

    const isRoot = (process.geteuid?.() ?? process.getuid?.()) === 0;
    const cliPath = join(import.meta.dirname, "../cli.ts");

    await t.test(
      "row 1: ancestor is a regular file (XDG_STATE_HOME is a file) degrades to no-op and CLI worktree inventory --json returns ok",
      async (st) => {
        const stateFile = join(root, "state-file");
        writeFileSync(stateFile, "", { mode: 0o600 });

        await st.test("resolveInventoryStallWitness degrades to noopStallWitness", async () => {
          const resolved = resolveInventoryStallWitness({
            env: { AGENT_EVIDENCE_ROOT_WITHIN: root, XDG_STATE_HOME: stateFile },
          });
          assert.equal(resolved.degraded, true);
          assert.equal(resolved.reason, "witness-dir-not-directory");
          assert.equal(resolved.provider, noopStallWitness);

          const rows = await inventory({
            repo,
            cwd: repo,
            ownership: "none",
            refs: [],
            patterns: [],
            stallWitness: resolved.provider,
          });
          const [first] = rows;
          assert.ok(first);
          assert.equal(rows.length, 2);
          assert.equal(first.verdict, "keep");
          assert.equal(first.reason, "primary-checkout");
        });

        await st.test("CLI worktree inventory --json returns ok, not COMMAND_FAILED", () => {
          const cliEnv: NodeJS.ProcessEnv = {
            ...process.env,
            XDG_STATE_HOME: stateFile,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
          };
          const result = childProcess.spawnSync(
            process.execPath,
            [cliPath, "worktree", "inventory", "--repo-dir", repo, "--json"],
            { env: cliEnv, encoding: "utf8" },
          );
          assert.equal(result.status, 0, result.stderr || result.stdout);
          const envelope = JSON.parse(result.stdout) as {
            ok: boolean;
            data: { verdict: string; reason: string }[];
            error: { code: string; message: string } | null;
          };
          assert.equal(envelope.ok, true);
          assert.equal(envelope.error, null);
          assert.equal(envelope.data.length, 2);
          assert.equal(envelope.data[0]?.reason, "primary-checkout");
        });
      },
    );

    await t.test(
      "row 2: parent dir has no permissions (mode 000) degrades to no-op and inventory succeeds",
      async (st) => {
        // capability: requires non-root euid so mode 000 parent blocks traversal.
        if (isRoot) {
          st.skip("running as root bypasses mode 000 directory permissions");
          return;
        }
        const noPerm = join(root, "no-perm");
        mkdirSync(noPerm, { mode: 0o700 });
        restoreModes.push(noPerm);
        chmodSync(noPerm, 0o000);
        try {
          const resolved = resolveInventoryStallWitness({
            env: { AGENT_EVIDENCE_ROOT_WITHIN: root, XDG_STATE_HOME: noPerm },
          });
          assert.equal(resolved.degraded, true);
          assert.equal(resolved.reason, "witness-dir-unreadable");
          assert.equal(resolved.provider, noopStallWitness);

          const rows = await inventory({
            repo,
            cwd: repo,
            ownership: "none",
            refs: [],
            patterns: [],
            stallWitness: resolved.provider,
          });
          const [first] = rows;
          assert.ok(first);
          assert.equal(rows.length, 2);
          assert.equal(first.reason, "primary-checkout");
        } finally {
          chmodSync(noPerm, 0o700);
        }
      },
    );

    await t.test(
      "row 3: dir missing and cannot be created (read-only parent mode 0500) degrades to no-op and inventory succeeds",
      async (st) => {
        // capability: requires non-root euid so read-only parent blocks mkdir.
        if (isRoot) {
          st.skip("running as root bypasses read-only parent directory permissions");
          return;
        }
        const roParent = join(root, "ro-parent");
        mkdirSync(roParent, { mode: 0o700 });
        restoreModes.push(roParent);
        chmodSync(roParent, 0o500);
        try {
          const resolved = resolveInventoryStallWitness({
            env: { AGENT_EVIDENCE_ROOT_WITHIN: root, XDG_STATE_HOME: roParent },
          });
          assert.equal(resolved.degraded, true);
          assert.equal(resolved.reason, "witness-dir-unreadable");
          assert.equal(resolved.provider, noopStallWitness);

          const rows = await inventory({
            repo,
            cwd: repo,
            ownership: "none",
            refs: [],
            patterns: [],
            stallWitness: resolved.provider,
          });
          const [first] = rows;
          assert.ok(first);
          assert.equal(rows.length, 2);
          assert.equal(first.reason, "primary-checkout");
        } finally {
          chmodSync(roParent, 0o700);
        }
      },
    );

    await t.test(
      "row 4: usable dir (control) activates witness and inventory succeeds",
      async (st) => {
        // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
        if (resolveFlock() === undefined) {
          st.skip("util-linux flock unavailable");
          return;
        }
        const usableState = join(root, "usable-state");
        mkdirSync(usableState, { mode: 0o700 });

        const resolved = resolveInventoryStallWitness({
          env: { AGENT_EVIDENCE_ROOT_WITHIN: root, XDG_STATE_HOME: usableState },
        });
        assert.equal(resolved.degraded, false);
        assert.notEqual(resolved.provider, noopStallWitness);

        const rows = await inventory({
          repo,
          cwd: repo,
          ownership: "none",
          refs: [],
          patterns: [],
          stallWitness: resolved.provider,
        });
        const [first] = rows;
        assert.ok(first);
        assert.equal(rows.length, 2);
        assert.equal(first.reason, "primary-checkout");
      },
    );
  },
);
