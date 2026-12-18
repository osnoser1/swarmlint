import assert from "node:assert/strict";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { childProcess, execFileSync } from "../test/worktree-process.ts";
import {
  adminAdmissionKey,
  admissionLockPath,
  createLinuxAdmissionProvider,
  pathAdmissionKey,
  probeAdmissionHeld,
} from "./admission.ts";
import { resolveFlock } from "./git.ts";
import { inventory } from "./inventory.ts";
import {
  builtInRecoveryGuide,
  commitTerminalRecord,
  createDispatchRecord,
  dispatchRecordPath,
  ensureRepoJournalDirectory,
  generationCompletedPath,
  hashPathBytes,
  readDispatchRecord,
  readTerminalRecord,
  terminalRecordPath,
  utf8PathBytes,
  writeDispatchRecord,
} from "./journal.ts";
import { isTmpPath } from "./lock-dir.ts";
import {
  captureCheckoutPins,
  checkExplicitOrphanJournal,
  reconcileJournalUnderAdmission,
  scanOrphanJournal,
} from "./recovery.ts";
import { createLinuxStallWitness, repoWitnessScope } from "./stall-witness.ts";

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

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
  throw new Error("No writable local directory outside /tmp available for recovery tests.");
}

function makeFixture(t: TestContext, prefix = "sr-s3-") {
  const root = realpathSync(mkdtempSync(join(nonTmpRoot(), prefix)));
  const restoreModes: string[] = [];
  t.after(() => {
    for (const p of restoreModes) {
      try {
        chmodSync(p, 0o700);
      } catch {
        // Ignore already removed paths.
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo");
  const trees = join(root, "trees");
  const topic = join(trees, "topic");
  const stateDir = join(root, "state");
  const journalDir = join(stateDir, "swarmready", "journal");
  const lockDir = join(stateDir, "swarmready", "worktree-locks");
  const witnessDir = join(lockDir, "witness");
  mkdirSync(repo, { mode: 0o700 });
  mkdirSync(trees, { mode: 0o700 });
  mkdirSync(stateDir, { mode: 0o700 });
  mkdirSync(join(stateDir, "swarmready"), { mode: 0o700 });
  mkdirSync(journalDir, { mode: 0o700 });
  mkdirSync(lockDir, { mode: 0o700 });
  mkdirSync(witnessDir, { mode: 0o700 });

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=fixture@localhost",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  );
  git("worktree", "add", "-b", "topic", topic);
  const common = realpathSync(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
  const admin = realpathSync(
    execFileSync("git", ["-C", topic, "rev-parse", "--path-format=absolute", "--git-dir"], {
      env: gitEnv,
      stdio: ["ignore", "pipe", "pipe"],
    })
      .toString()
      .trim(),
  );
  const head = git("rev-parse", "HEAD");
  return {
    root,
    repo,
    trees,
    topic,
    common,
    admin,
    head,
    stateDir,
    journalDir,
    lockDir,
    witnessDir,
    restoreModes,
    git,
  };
}

// Spawn a short-lived child holding flock(2) on lockPath until stopped.
async function spawnFlockHolder(
  t: TestContext,
  lockPath: string,
  mode: "exclusive" | "shared" = "exclusive",
): Promise<{ alive: () => boolean; stop: () => Promise<void> }> {
  const script = `
    const fs = require("node:fs");
    const cp = require("node:child_process");
    const [lockPath, mode] = process.argv.slice(1);
    const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
    const args = mode === "shared" ? ["-s", "-n", "1"] : ["-n", "1"];
    const r = cp.spawnSync("/usr/bin/flock", args, { stdio: ["ignore", fd, "ignore"] });
    if (r.status !== 0) process.exit(2);
    process.stdout.write("ready\\n");
    process.stdin.resume();
    process.stdin.on("end", () => { fs.closeSync(fd); process.exit(0); });
  `;
  const child = childProcess.spawn(process.execPath, ["-e", script, lockPath, mode], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stopped = false;
  const alive = () => child.exitCode === null && child.signalCode === null;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const exited = new Promise<void>((resolve) => {
      if (!alive()) {
        resolve();
        return;
      }
      child.once("exit", () => resolve());
    });
    try {
      child.stdin.end();
    } catch {
      // Ignore already closed stdin.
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
      if (!out.includes("ready\n")) reject(new Error("flock holder exited " + code + ": " + err));
    });
  });
  return { alive, stop };
}

function runInventoryCli(repo: string, extraEnv: NodeJS.ProcessEnv) {
  const cliPath = join(import.meta.dirname, "../cli.ts");
  return childProcess.spawnSync(
    process.execPath,
    [
      "--import",
      new URL("../test/idle-process.ts", import.meta.url).href,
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
    ],
    {
      cwd: repo,
      env: {
        ...gitEnv,
        ...extraEnv,
      },
      encoding: "utf8",
    },
  );
}

void test(
  "F22 + F23: journal keyed by canonical path finds record after parent becomes a symlink",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const f = makeFixture(t, "sr-f22-");
    const commonBytes = utf8PathBytes(f.common);
    const oldParent = join(f.root, "parent-orig");
    const realParent = join(f.root, "parent-real");
    mkdirSync(oldParent, { mode: 0o700 });
    const registeredPath = join(oldParent, "wt-sym");
    f.git("worktree", "add", "-b", "sym-branch", registeredPath);
    const adminPath = realpathSync(
      execFileSync(
        "git",
        ["-C", registeredPath, "rev-parse", "--path-format=absolute", "--git-dir"],
        {
          env: gitEnv,
          stdio: ["ignore", "pipe", "pipe"],
        },
      )
        .toString()
        .trim(),
    );

    // Move parent directory and replace original path with a symlink to the new parent.
    renameSync(oldParent, realParent);
    symlinkSync(realParent, oldParent);
    const canonicalPath = join(realParent, "wt-sym");
    const canonicalTargetBytes = utf8PathBytes(canonicalPath);
    const rawTargetBytes = utf8PathBytes(registeredPath);
    const adminBytes = utf8PathBytes(adminPath);

    const captured = await captureCheckoutPins(canonicalTargetBytes, adminBytes);
    assert.equal(captured.ok, true);

    // Write dispatch record keyed by canonical path (rank-0 admission key) storing raw bytes inside.
    const record = createDispatchRecord({
      commonBytes,
      canonicalTargetBytes,
      rawTargetBytes,
      canonicalAdminBytes: adminBytes,
      branch: "sym-branch",
      headOid: f.head,
      pins: captured.pins,
    });
    const written = writeDispatchRecord(f.journalDir, record);
    assert.equal(written.ok, true);

    // Simulate B12 partial removal: admin & registration removed while orphan dir remains on disk.
    rmSync(adminPath, { recursive: true, force: true });
    assert.ok(existsSync(canonicalPath));

    // Explicit --path using the old symlinked spelling MUST NOT return registration-missing -> L.
    const orphanCheck = await checkExplicitOrphanJournal({
      repo: f.repo,
      commonBytes,
      rawTargetBytes,
      journalDir: f.journalDir,
    });
    assert.equal(orphanCheck.outcome, "recovery-required");
    assert.equal(orphanCheck.branch, 3);
    assert.equal(orphanCheck.exitCode, 1);
    assert.ok(orphanCheck.next.includes("; cat "), orphanCheck.next);

    // Now remove the target directory (ENOENT) and test F22 + F23 together via symlinked parent.
    rmSync(canonicalPath, { recursive: true, force: true });
    const goneCheck = await checkExplicitOrphanJournal({
      repo: f.repo,
      commonBytes,
      rawTargetBytes,
      journalDir: f.journalDir,
    });
    assert.equal(goneCheck.outcome, "admit-for-reconciliation");
    assert.equal(goneCheck.canonicalTargetBytes.toString("utf8"), canonicalPath);
    const admission = createLinuxAdmissionProvider({ lockDir: f.lockDir });
    const keys = [
      pathAdmissionKey(commonBytes, goneCheck.canonicalTargetBytes),
      adminAdmissionKey(commonBytes, goneCheck.canonicalAdminBytes),
    ];
    const hold = await admission.acquire(keys, "exclusive", performance.now() + 2000);
    assert.ok(hold);
    try {
      const reconciled = await reconcileJournalUnderAdmission({
        repo: f.repo,
        commonBytes,
        canonicalTargetBytes: goneCheck.canonicalTargetBytes,
        registered: false,
        admission,
        hold,
        journalDir: f.journalDir,
      });
      assert.equal(reconciled.outcome, "completed");
      assert.equal(reconciled.branch, 2);
      assert.equal(reconciled.reason, "already-retired");
      assert.equal(reconciled.exitCode, 0);
    } finally {
      await admission.release(hold);
    }
  },
);

void test(
  "Step 2.5 B13 four-branch state machine + F27 (no branch ref required in branch 2; superseded on path reuse)",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const f = makeFixture(t, "sr-b13-");
    const commonBytes = utf8PathBytes(f.common);
    const targetBytes = utf8PathBytes(f.topic);
    const adminBytes = utf8PathBytes(f.admin);
    const admission = createLinuxAdmissionProvider({ lockDir: f.lockDir });
    const rank0Key = pathAdmissionKey(commonBytes, targetBytes);
    const rank1Key = adminAdmissionKey(commonBytes, adminBytes);
    const keys = [rank0Key, rank1Key];

    const pins1 = await captureCheckoutPins(targetBytes, adminBytes);
    assert.equal(pins1.ok, true);

    // 1. Branch 1 (aborted): crash before spawn / after clean Git 128 — checkout intact.
    await t.test("Branch 1: intact checkout resolves aborted -> continue-live", async () => {
      const rec = createDispatchRecord({
        attemptId: "b1-attempt",
        commonBytes,
        canonicalTargetBytes: targetBytes,
        rawTargetBytes: targetBytes,
        canonicalAdminBytes: adminBytes,
        branch: "topic",
        headOid: f.head,
        pins: pins1.pins,
      });
      assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);
      const hold = await admission.acquire(keys, "exclusive", performance.now() + 2000);
      assert.ok(hold);
      try {
        const res = await reconcileJournalUnderAdmission({
          repo: f.repo,
          commonBytes,
          canonicalTargetBytes: targetBytes,
          registered: true,
          liveAdminBytes: adminBytes,
          admission,
          hold,
          journalDir: f.journalDir,
        });
        assert.equal(res.outcome, "aborted");
        assert.equal(res.branch, 1);
        assert.equal(res.action, "continue-live");
        assert.equal(res.exitCode, 0);
        assert.equal(lstatSync(res.terminalPath).mode & 0o777, 0o600);
        assert.equal(
          readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, targetBytes)).status,
          "missing",
        );
      } finally {
        await admission.release(hold);
      }
    });

    // 2. Admission lost (F12): external lock unlink before reconciliation returns admission-lost -> R.
    await t.test(
      "F12: external lock unlink returns admission-lost without touching journal",
      async () => {
        const rec = createDispatchRecord({
          attemptId: "f12-attempt",
          commonBytes,
          canonicalTargetBytes: targetBytes,
          rawTargetBytes: targetBytes,
          canonicalAdminBytes: adminBytes,
          branch: "topic",
          headOid: f.head,
          pins: pins1.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);
        const hold = await admission.acquire(keys, "exclusive", performance.now() + 2000);
        assert.ok(hold);
        try {
          unlinkSync(admissionLockPath(f.lockDir, rank0Key));
          const res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: targetBytes,
            registered: true,
            liveAdminBytes: adminBytes,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(res.outcome, "admission-lost");
          assert.equal(res.exitCode, 0);
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, targetBytes)).status,
            "ok",
          );
        } finally {
          await admission.release(hold);
          rmSync(dispatchRecordPath(f.journalDir, commonBytes, targetBytes), { force: true });
        }
      },
    );

    // 3. Branch 4: broken/replaced .git and lstat errors while old target & admin inodes remain -> recovery-required -> H (NOT superseded).
    await t.test(
      "Branch 4: missing/replaced .git and lstat errors while old inodes remain stay recovery-required -> H",
      async () => {
        const wtB4 = join(f.trees, "wt-b4");
        f.git("worktree", "add", "-b", "b4-branch", wtB4);
        const adminB4 = realpathSync(
          execFileSync("git", ["-C", wtB4, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const wtB4Bytes = utf8PathBytes(wtB4);
        const adminB4Bytes = utf8PathBytes(adminB4);
        const pinsB4 = await captureCheckoutPins(wtB4Bytes, adminB4Bytes);
        assert.equal(pinsB4.ok, true);

        const rec = createDispatchRecord({
          attemptId: "b4-missing-git",
          commonBytes,
          canonicalTargetBytes: wtB4Bytes,
          rawTargetBytes: wtB4Bytes,
          canonicalAdminBytes: adminB4Bytes,
          branch: "b4-branch",
          headOid: f.head,
          pins: pinsB4.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

        // Delete .git file while target & admin inodes still exist.
        rmSync(join(wtB4, ".git"), { force: true });
        const b4Keys = [
          pathAdmissionKey(commonBytes, wtB4Bytes),
          adminAdmissionKey(commonBytes, adminB4Bytes),
        ];
        const hold = await admission.acquire(b4Keys, "exclusive", performance.now() + 2000);
        assert.ok(hold);
        try {
          const res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: wtB4Bytes,
            registered: true,
            liveAdminBytes: adminB4Bytes,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(res.outcome, "recovery-required");
          assert.equal(res.branch, 4);
          assert.equal(res.exitCode, 1);
          assert.ok(res.next.includes(builtInRecoveryGuide.branch4), res.next);
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, wtB4Bytes)).status,
            "ok",
          );

          // Replacing .git with a new regular file while old target & admin inodes remain STILL hits Branch 4 (NOT superseded).
          writeFileSync(join(wtB4, ".git"), "gitdir: " + adminB4 + "\n", { mode: 0o600 });
          const replacedGitRes = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: wtB4Bytes,
            registered: true,
            liveAdminBytes: adminB4Bytes,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(replacedGitRes.outcome, "recovery-required");
          assert.equal(replacedGitRes.branch, 4);

          // lstat error (e.g. EACCES) also hits Branch 4 and retains marker.
          const errRes = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: wtB4Bytes,
            registered: true,
            liveAdminBytes: adminB4Bytes,
            admission,
            hold,
            journalDir: f.journalDir,
            lstatBatch: () =>
              Promise.resolve([
                { status: "error", code: "EACCES" },
                { status: "error", code: "EACCES" },
                { status: "error", code: "EACCES" },
              ]),
          });
          assert.equal(errRes.outcome, "recovery-required");
          assert.equal(errRes.branch, 4);
        } finally {
          await admission.release(hold);
        }
      },
    );

    // No-dispatch Step 2.5 checks: pin change and missing admin without completion.
    await t.test(
      "Step 2.5 no-dispatch checks: checkout-changed and missing-admin without completion",
      async () => {
        const hold = await admission.acquire(keys, "exclusive", performance.now() + 2000);
        assert.ok(hold);
        try {
          const changed = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: targetBytes,
            registered: true,
            liveAdminBytes: adminBytes,
            step1Pins: {
              ...pins1.pins,
              target: { ...pins1.pins.target, birthtimeNs: "1" },
            },
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(changed.outcome, "checkout-changed");
          assert.equal(changed.exitCode, 0);

          const missingAdmin = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: targetBytes,
            registered: true,
            liveAdminBytes: adminBytes,
            step1Pins: pins1.pins,
            admission,
            hold,
            journalDir: f.journalDir,
            lstatBatch: () =>
              Promise.resolve([
                {
                  status: "present",
                  kind: "dir",
                  dev: pins1.pins.target.dev,
                  ino: pins1.pins.target.ino,
                  birthtimeNs: pins1.pins.target.birthtimeNs,
                },
                {
                  status: "present",
                  kind: "file",
                  dev: pins1.pins.gitFile.dev,
                  ino: pins1.pins.gitFile.ino,
                  birthtimeNs: pins1.pins.gitFile.birthtimeNs,
                },
                { status: "missing" },
              ]),
          });
          assert.equal(missingAdmin.outcome, "recovery-required");
          assert.equal(missingAdmin.branch, "missingAdmin");
          assert.equal(missingAdmin.exitCode, 1);
          // Nit #6: no dispatch file exists on disk, so H must not cat dispatchPath.
          assert.ok(!missingAdmin.next.includes("cat "), missingAdmin.next);
          assert.ok(!missingAdmin.next.includes(missingAdmin.journalPath), missingAdmin.next);
          const shMissing = childProcess.spawnSync("/bin/sh", ["-c", missingAdmin.next], {
            encoding: "utf8",
          });
          assert.equal(shMissing.status, 0, shMissing.stderr);
        } finally {
          await admission.release(hold);
        }
      },
    );

    // 4. Branch 4: registration absent, target ENOENT, admin still exists -> recovery-required -> H (with ';' showing journal).
    await t.test(
      "Branch 4 + F26: target ENOENT with lingering admin gives recovery-required and H shows journal",
      async () => {
        const wtLingering = join(f.trees, "wt-lingering");
        f.git("worktree", "add", "-b", "lingering-branch", wtLingering);
        const adminLingering = realpathSync(
          execFileSync(
            "git",
            ["-C", wtLingering, "rev-parse", "--path-format=absolute", "--git-dir"],
            { env: gitEnv, stdio: ["ignore", "pipe", "pipe"] },
          )
            .toString()
            .trim(),
        );
        const tBytes = utf8PathBytes(wtLingering);
        const aBytes = utf8PathBytes(adminLingering);
        const pins = await captureCheckoutPins(tBytes, aBytes);
        assert.equal(pins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "b4-lingering-admin",
          commonBytes,
          canonicalTargetBytes: tBytes,
          rawTargetBytes: tBytes,
          canonicalAdminBytes: aBytes,
          branch: "lingering-branch",
          headOid: f.head,
          pins: pins.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);
        rmSync(wtLingering, { recursive: true, force: true });

        const lKeys = [
          pathAdmissionKey(commonBytes, tBytes),
          adminAdmissionKey(commonBytes, aBytes),
        ];
        const hold = await admission.acquire(lKeys, "exclusive", performance.now() + 2000);
        assert.ok(hold);
        try {
          const res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: tBytes,
            registered: false,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(res.outcome, "recovery-required");
          assert.equal(res.branch, 4);
          assert.equal(res.exitCode, 1);
          const sh = childProcess.spawnSync("/bin/sh", ["-c", res.next], { encoding: "utf8" });
          assert.equal(sh.status, 0, sh.stderr);
          assert.ok(sh.stdout.includes("b4-lingering-admin"), sh.stdout);
        } finally {
          await admission.release(hold);
        }
      },
    );

    // 5. F27 Branch 2 without local branch ref: completed removal whose local branch was later deleted.
    await t.test(
      "F27 Branch 2: completed removal resolves already-retired even after local branch deletion",
      async () => {
        const wtF27 = join(f.trees, "wt-f27-branch-gone");
        f.git("worktree", "add", "-b", "branch-deleted-later", wtF27);
        const adminF27 = realpathSync(
          execFileSync("git", ["-C", wtF27, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const tBytes = utf8PathBytes(wtF27);
        const aBytes = utf8PathBytes(adminF27);
        const pins = await captureCheckoutPins(tBytes, aBytes);
        assert.equal(pins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "f27-branch-deleted",
          generation: "gen-f27-b2",
          commonBytes,
          canonicalTargetBytes: tBytes,
          rawTargetBytes: tBytes,
          canonicalAdminBytes: aBytes,
          branch: "branch-deleted-later",
          headOid: f.head,
          pins: pins.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

        // Git removes worktree cleanly (process crashes before writing completed), then branch is deleted later.
        f.git("worktree", "remove", "--", wtF27);
        f.git("branch", "-D", "branch-deleted-later");

        const b2Keys = [
          pathAdmissionKey(commonBytes, tBytes),
          adminAdmissionKey(commonBytes, aBytes),
        ];
        const hold = await admission.acquire(b2Keys, "exclusive", performance.now() + 2000);
        assert.ok(hold);
        try {
          const res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: tBytes,
            registered: false,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(res.outcome, "completed");
          assert.equal(res.branch, 2);
          assert.equal(res.verdict, "already-retired");
          assert.equal(res.reason, "already-retired");
          assert.equal(res.exitCode, 0);
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, tBytes)).status,
            "missing",
          );
          const completedRead = readTerminalRecord(
            terminalRecordPath(f.journalDir, commonBytes, tBytes, "completed"),
            "completed",
          );
          assert.equal(completedRead.status, "ok");
        } finally {
          await admission.release(hold);
        }

        // Subsequent explicit check with --generation returns already-retired (not registration-missing).
        const explicitGen = await checkExplicitOrphanJournal({
          repo: f.repo,
          commonBytes,
          rawTargetBytes: tBytes,
          requestedGeneration: "gen-f27-b2",
          journalDir: f.journalDir,
        });
        assert.equal(explicitGen.outcome, "already-retired");
        assert.equal(explicitGen.exitCode, 0);

        // Without --generation and without dispatch marker, explicit lookup returns registration-missing -> L (F1).
        const explicitNoGen = await checkExplicitOrphanJournal({
          repo: f.repo,
          commonBytes,
          rawTargetBytes: tBytes,
          journalDir: f.journalDir,
        });
        assert.equal(explicitNoGen.outcome, "registration-missing");
        assert.equal(explicitNoGen.exitCode, 0);
      },
    );

    // 6. F27 Superseded: path reused by a new checkout after unrecorded completion AND after operator removed B12 orphan.
    await t.test(
      "F27 superseded: path reused after unrecorded completion un-wedges cleanly",
      async () => {
        const wtReuse = join(f.trees, "wt-reuse");
        f.git("worktree", "add", "-b", "reuse-1", wtReuse);
        const adminOld = realpathSync(
          execFileSync("git", ["-C", wtReuse, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const tBytes = utf8PathBytes(wtReuse);
        const aOldBytes = utf8PathBytes(adminOld);
        const oldPins = await captureCheckoutPins(tBytes, aOldBytes);
        assert.equal(oldPins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "f27-unrecorded",
          generation: "gen-old",
          commonBytes,
          canonicalTargetBytes: tBytes,
          rawTargetBytes: tBytes,
          canonicalAdminBytes: aOldBytes,
          branch: "reuse-1",
          headOid: f.head,
          pins: oldPins.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

        // Unrecorded completion, then brand-new worktree created at the exact same path.
        f.git("worktree", "remove", "--", wtReuse);
        f.git("worktree", "add", "-b", "reuse-2", wtReuse);
        const adminNew = realpathSync(
          execFileSync("git", ["-C", wtReuse, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const aNewBytes = utf8PathBytes(adminNew);

        const sKeys = [
          pathAdmissionKey(commonBytes, tBytes),
          adminAdmissionKey(commonBytes, aNewBytes),
        ];
        const hold = await admission.acquire(sKeys, "exclusive", performance.now() + 2000);
        assert.ok(hold);
        try {
          const res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: tBytes,
            registered: true,
            liveAdminBytes: aNewBytes,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(res.outcome, "superseded");
          assert.equal(res.branch, "superseded");
          assert.equal(res.action, "continue-live");
          assert.equal(res.exitCode, 0);
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, tBytes)).status,
            "missing",
          );
          const supRead = readTerminalRecord(
            terminalRecordPath(f.journalDir, commonBytes, tBytes, "superseded"),
            "superseded",
          );
          assert.equal(supRead.status, "ok");
        } finally {
          await admission.release(hold);
        }
      },
    );

    await t.test(
      "F27 superseded: operator removes B12 orphan and reuses path; old --generation stops safely",
      async () => {
        const wtOrphan = join(f.trees, "wt-b12-reuse");
        f.git("worktree", "add", "-b", "orphan-1", wtOrphan);
        const adminOld = realpathSync(
          execFileSync(
            "git",
            ["-C", wtOrphan, "rev-parse", "--path-format=absolute", "--git-dir"],
            {
              env: gitEnv,
              stdio: ["ignore", "pipe", "pipe"],
            },
          )
            .toString()
            .trim(),
        );
        const tBytes = utf8PathBytes(wtOrphan);
        const aOldBytes = utf8PathBytes(adminOld);
        const oldPins = await captureCheckoutPins(tBytes, aOldBytes);
        assert.equal(oldPins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "f27-b12-orphan",
          generation: "gen-orphan-old",
          commonBytes,
          canonicalTargetBytes: tBytes,
          rawTargetBytes: tBytes,
          canonicalAdminBytes: aOldBytes,
          branch: "orphan-1",
          headOid: f.head,
          pins: oldPins.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

        // Simulate B12 partial removal: admin deleted, orphan dir left behind.
        rmSync(adminOld, { recursive: true, force: true });
        const b3Keys = [
          pathAdmissionKey(commonBytes, tBytes),
          adminAdmissionKey(commonBytes, aOldBytes),
        ];
        const holdB3 = await admission.acquire(b3Keys, "exclusive", performance.now() + 2000);
        assert.ok(holdB3);
        try {
          const b3Res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: tBytes,
            registered: false,
            admission,
            hold: holdB3,
            journalDir: f.journalDir,
          });
          assert.equal(b3Res.outcome, "recovery-required");
          assert.equal(b3Res.branch, 3);
        } finally {
          await admission.release(holdB3);
        }

        // Operator removes orphan dir and creates a new worktree at the same path.
        rmSync(wtOrphan, { recursive: true, force: true });
        f.git("worktree", "add", "-b", "orphan-2", wtOrphan);
        const adminNew = realpathSync(
          execFileSync(
            "git",
            ["-C", wtOrphan, "rev-parse", "--path-format=absolute", "--git-dir"],
            {
              env: gitEnv,
              stdio: ["ignore", "pipe", "pipe"],
            },
          )
            .toString()
            .trim(),
        );
        const aNewBytes = utf8PathBytes(adminNew);

        // Calling with stale --generation resolves superseded and stops with checkout-changed -> L (never touches replacement).
        const holdSup = await admission.acquire(
          [pathAdmissionKey(commonBytes, tBytes), adminAdmissionKey(commonBytes, aNewBytes)],
          "exclusive",
          performance.now() + 2000,
        );
        assert.ok(holdSup);
        try {
          const supRes = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: tBytes,
            registered: true,
            liveAdminBytes: aNewBytes,
            requestedGeneration: "gen-orphan-old",
            admission,
            hold: holdSup,
            journalDir: f.journalDir,
          });
          assert.equal(supRes.outcome, "superseded");
          assert.equal(supRes.action, "stop");
          assert.equal(supRes.reason, "checkout-changed");
          assert.equal(supRes.exitCode, 0);
        } finally {
          await admission.release(holdSup);
        }
      },
    );

    // 7. Crash-after-terminal-write window: stale dispatch + matching completed record cleans up cleanly.
    await t.test(
      "Crash window: leftover dispatch alongside matching completed record cleans up to already-retired",
      async () => {
        const wtCrash = join(f.trees, "wt-crash-window");
        f.git("worktree", "add", "-b", "crash-win", wtCrash);
        const adminCrash = realpathSync(
          execFileSync("git", ["-C", wtCrash, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const tBytes = utf8PathBytes(wtCrash);
        const aBytes = utf8PathBytes(adminCrash);
        const pins = await captureCheckoutPins(tBytes, aBytes);
        assert.equal(pins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "crash-win-attempt",
          commonBytes,
          canonicalTargetBytes: tBytes,
          rawTargetBytes: tBytes,
          canonicalAdminBytes: aBytes,
          branch: "crash-win",
          headOid: f.head,
          pins: pins.pins,
        });
        assert.equal(
          commitTerminalRecord(f.journalDir, rec, "completed", "Done before crash.").ok,
          true,
        );
        // Re-create dispatch file to simulate crash before unlinkSync.
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);
        f.git("worktree", "remove", "--", wtCrash);

        const hold = await admission.acquire(
          [pathAdmissionKey(commonBytes, tBytes), adminAdmissionKey(commonBytes, aBytes)],
          "exclusive",
          performance.now() + 2000,
        );
        assert.ok(hold);
        try {
          const res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: tBytes,
            registered: false,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(res.outcome, "completed");
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, tBytes)).status,
            "missing",
          );
        } finally {
          await admission.release(hold);
        }
      },
    );

    // 8. Nit #5 crash window: completed-gen-* written before completed-*.
    await t.test(
      "Nit #5 crash window: pre-existing completed-gen-* with leftover dispatch still completes both records",
      async () => {
        const wtGen = join(f.trees, "wt-gen-crash");
        f.git("worktree", "add", "-b", "gen-crash-branch", wtGen);
        const adminGen = realpathSync(
          execFileSync("git", ["-C", wtGen, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const tBytes = utf8PathBytes(wtGen);
        const aBytes = utf8PathBytes(adminGen);
        const pins = await captureCheckoutPins(tBytes, aBytes);
        assert.equal(pins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "gen-crash-attempt",
          generation: "gen-crash-1",
          commonBytes,
          canonicalTargetBytes: tBytes,
          rawTargetBytes: tBytes,
          canonicalAdminBytes: aBytes,
          branch: "gen-crash-branch",
          headOid: f.head,
          pins: pins.pins,
        });
        // Commit once, then remove completed-* and restore dispatched-* to simulate
        // crashing right after completed-gen-* synced and before completed-* wrote.
        assert.equal(
          commitTerminalRecord(f.journalDir, rec, "completed", "Done before crash.").ok,
          true,
        );
        const genPath = generationCompletedPath(f.journalDir, commonBytes, "gen-crash-1");
        const completedPath = terminalRecordPath(f.journalDir, commonBytes, tBytes, "completed");
        assert.equal(readTerminalRecord(genPath, "completed").status, "ok");
        rmSync(completedPath, { force: true });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);
        f.git("worktree", "remove", "--", wtGen);

        const hold = await admission.acquire(
          [pathAdmissionKey(commonBytes, tBytes), adminAdmissionKey(commonBytes, aBytes)],
          "exclusive",
          performance.now() + 2000,
        );
        assert.ok(hold);
        try {
          const res = await reconcileJournalUnderAdmission({
            repo: f.repo,
            commonBytes,
            canonicalTargetBytes: tBytes,
            registered: false,
            admission,
            hold,
            journalDir: f.journalDir,
          });
          assert.equal(res.outcome, "completed");
          assert.equal(readTerminalRecord(genPath, "completed").status, "ok");
          assert.equal(readTerminalRecord(completedPath, "completed").status, "ok");
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, tBytes)).status,
            "missing",
          );
        } finally {
          await admission.release(hold);
        }
      },
    );
  },
);

void test(
  "F24: unfiltered and inventory runs probe admission without blocking and do not list intact branch-1 or in-progress retires as recovery-required -> H",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const f = makeFixture(t, "sr-f24-");
    const commonBytes = utf8PathBytes(f.common);
    const targetBytes = utf8PathBytes(f.topic);
    const adminBytes = utf8PathBytes(f.admin);
    const pins = await captureCheckoutPins(targetBytes, adminBytes);
    assert.equal(pins.ok, true);

    const rec = createDispatchRecord({
      attemptId: "f24-attempt",
      commonBytes,
      canonicalTargetBytes: targetBytes,
      rawTargetBytes: targetBytes,
      canonicalAdminBytes: adminBytes,
      branch: "topic",
      headOid: f.head,
      pins: pins.pins,
    });
    assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

    // 1. Intact branch-1 checkout (admission lock free, pins match): NOT recovery-required -> H.
    await t.test(
      "intact branch-1 checkout reports exit-0 / R, never recovery-required -> H",
      async () => {
        const scan = await scanOrphanJournal({
          repo: f.repo,
          commonBytes,
          registered: [
            {
              index: 1,
              entry: {
                id: "topic",
                path: f.topic,
                raw: f.topic,
                branch: "topic",
                head: f.head,
                primary: false,
                pathValid: true,
                valid: true,
                locked: false,
                prunable: false,
              },
              canonicalTarget: f.topic,
              canonicalAdmin: f.admin,
            },
          ],
          retry: "swarmready worktree retire --repo-dir " + f.repo + " --json",
          journalDir: f.journalDir,
          lockDir: f.lockDir,
        });
        assert.equal(scan.degraded, false);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "branch-1-intact");
        assert.equal(finding.exitCode, 0);

        // Full CLI worktree inventory --json stays ok (exit 0) and emits zero recovery-required rows.
        const cli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
        assert.equal(cli.status, 0, cli.stderr || cli.stdout);
        const env = JSON.parse(cli.stdout) as {
          ok: boolean;
          data: { path: string; reason: string; next: string }[];
        };
        assert.equal(env.ok, true);
        assert.equal(
          env.data.some((row) => row.reason === "recovery-required"),
          false,
        );
      },
    );

    // 2. In-progress retire (child holds exclusive flock on rank-0 lock): probe is non-blocking and reports retirement-in-progress (exit 0).
    await t.test(
      "in-progress retire reports retirement-in-progress without blocking (still registered & mid-deregistration)",
      async () => {
        const rank0Path = admissionLockPath(f.lockDir, pathAdmissionKey(commonBytes, targetBytes));
        const holder = await spawnFlockHolder(t, rank0Path, "exclusive");
        try {
          const cli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
          // Holder stayed alive the entire time, proving inventory returned without waiting on admission.
          assert.equal(holder.alive(), true);
          assert.equal(cli.status, 0, cli.stderr || cli.stdout);
          const env = JSON.parse(cli.stdout) as {
            ok: boolean;
            data: { path: string; reason: string; next: string }[];
          };
          assert.equal(env.ok, true);
          const topicRow = env.data.find((row) => row.path === f.topic);
          assert.ok(topicRow);
          assert.equal(topicRow.reason, "retirement-in-progress");
          assert.equal(
            env.data.some((row) => row.reason === "recovery-required"),
            false,
          );

          // Even after Git deregisters the checkout mid-Step-7, while holder keeps admission, report in-progress (not recovery-required).
          const scanDeregistered = await scanOrphanJournal({
            repo: f.repo,
            commonBytes,
            registered: [],
            retry: "swarmready worktree retire --repo-dir " + f.repo + " --json",
            journalDir: f.journalDir,
            lockDir: f.lockDir,
          });
          assert.equal(holder.alive(), true);
          assert.equal(scanDeregistered.findings.length, 1);
          const [deregFinding] = scanDeregistered.findings;
          assert.ok(deregFinding !== undefined);
          assert.equal(deregFinding.kind, "in-progress");
          assert.equal(deregFinding.reason, "retirement-in-progress");
          assert.equal(deregFinding.exitCode, 0);
        } finally {
          await holder.stop();
        }
      },
    );

    // 3. Control: once lock is released AND B12 orphan exists (admin gone, target remains), inventory emits recovery-required -> H (exit 1).
    await t.test(
      "B12 partial-removal orphan emits recovery-required -> H (exit 1) in inventory",
      () => {
        rmSync(f.admin, { recursive: true, force: true });
        const cli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
        assert.equal(cli.status, 1, cli.stdout);
        const env = JSON.parse(cli.stdout) as {
          ok: boolean;
          data: { path: string; reason: string; next: string }[];
          error: { code: string; nextAction: string } | null;
        };
        assert.equal(env.ok, false);
        assert.equal(env.error?.code, "WORKTREE_ACTION_REQUIRED");
        const orphanRow = env.data.find((row) => row.reason === "recovery-required");
        assert.ok(orphanRow);
        assert.equal(orphanRow.path, f.topic);
        assert.ok(orphanRow.next.includes("; cat "), orphanRow.next);
      },
    );
  },
);

void test(
  "r1 blocking #1 (F24): non-UTF-8 peer or unresolvable admin must not turn intact Branch 1 into recovery-required (exit 1)",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const f = makeFixture(t, "sr-r1-b1-");
    const commonBytes = utf8PathBytes(f.common);
    const targetBytes = utf8PathBytes(f.topic);
    const adminBytes = utf8PathBytes(f.admin);
    const pins = await captureCheckoutPins(targetBytes, adminBytes);
    assert.equal(pins.ok, true);

    const rec = createDispatchRecord({
      attemptId: "r1-b1-peer-isolation",
      commonBytes,
      canonicalTargetBytes: targetBytes,
      rawTargetBytes: targetBytes,
      canonicalAdminBytes: adminBytes,
      branch: "topic",
      headOid: f.head,
      pins: pins.pins,
    });
    assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

    // Baseline: wt-a (topic) alone with intact Branch 1 dispatch exits 0.
    const beforeCli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
    assert.equal(beforeCli.status, 0, beforeCli.stderr || beforeCli.stdout);

    // Add a non-UTF-8 peer worktree so resolveIdentities clears candidate globally.
    const addPeer = childProcess.spawnSync(
      "/bin/sh",
      ["-c", 'git worktree add --detach "$1/peer-$(printf "\\377\\376")"', "sh", f.trees],
      { cwd: f.repo, env: gitEnv, encoding: "utf8" },
    );
    assert.equal(addPeer.status, 0, addPeer.stderr);

    // End-to-end CLI: wt-a must STILL stay exit 0 (never recovery-required -> H).
    const afterCli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
    assert.equal(afterCli.status, 0, afterCli.stderr || afterCli.stdout);
    const afterEnv = JSON.parse(afterCli.stdout) as {
      ok: boolean;
      data: { path: string; reason: string }[];
      error: { code: string } | null;
    };
    assert.equal(afterEnv.ok, true);
    assert.equal(afterEnv.error, null);
    assert.equal(
      afterEnv.data.some((row) => row.reason === "recovery-required"),
      false,
    );

    // Unresolvable admin (e.g. unreadable .git mode 0000) degrades to fail-safe exit-0 Keep (not recovery-required).
    const isRoot = (process.geteuid?.() ?? process.getuid?.()) === 0;
    if (!isRoot) {
      const gitFile = join(f.topic, ".git");
      chmodSync(gitFile, 0o000);
      try {
        const unreadableCli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
        assert.equal(unreadableCli.status, 0, unreadableCli.stderr || unreadableCli.stdout);
        const unreadableEnv = JSON.parse(unreadableCli.stdout) as {
          ok: boolean;
          data: { path: string; reason: string }[];
        };
        assert.equal(unreadableEnv.ok, true);
        assert.equal(
          unreadableEnv.data.some((row) => row.reason === "recovery-required"),
          false,
        );
        assert.equal(
          readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, targetBytes)).status,
          "ok",
        );
      } finally {
        chmodSync(gitFile, 0o600);
      }
    }
  },
);

void test(
  "#635: admin-unverified with replaced target and mode-000 .git reports Branch 4 recovery-required (exit 1) and keeps record",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const isRoot = (process.geteuid?.() ?? process.getuid?.()) === 0;
    // capability: requires non-root euid so mode 000 blocks reading .git.
    if (isRoot) {
      t.skip("running as root bypasses mode 000 on .git");
      return;
    }
    const f = makeFixture(t, "sr-635-");
    const commonBytes = utf8PathBytes(f.common);
    const wtA = join(f.trees, "wt-a");
    f.git("worktree", "add", "-b", "branch-wt-a", wtA);
    const adminA = realpathSync(
      execFileSync("git", ["-C", wtA, "rev-parse", "--path-format=absolute", "--git-dir"], {
        env: gitEnv,
        stdio: ["ignore", "pipe", "pipe"],
      })
        .toString()
        .trim(),
    );
    const targetBytes = utf8PathBytes(wtA);
    const adminBytes = utf8PathBytes(adminA);
    const pins = await captureCheckoutPins(targetBytes, adminBytes);
    assert.equal(pins.ok, true);

    const rec = createDispatchRecord({
      attemptId: "issue-635-replaced-target",
      commonBytes,
      canonicalTargetBytes: targetBytes,
      rawTargetBytes: targetBytes,
      canonicalAdminBytes: adminBytes,
      branch: "branch-wt-a",
      headOid: f.head,
      pins: pins.pins,
    });
    assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

    // Add a peer worktree whose path is not UTF-8 so global identity lookup clears candidate.admin.
    const addPeer = childProcess.spawnSync(
      "/bin/sh",
      ["-c", 'git worktree add --detach "$1/peer-$(printf "\\377\\376")"', "sh", f.trees],
      { cwd: f.repo, env: gitEnv, encoding: "utf8" },
    );
    assert.equal(addPeer.status, 0, addPeer.stderr);

    // Replace wt-a with a new directory whose .git is mode 000, keeping the old admin directory.
    rmSync(wtA, { recursive: true, force: true });
    mkdirSync(wtA, { mode: 0o700 });
    const newGitFile = join(wtA, ".git");
    writeFileSync(newGitFile, "gitdir: " + adminA + "\n", { mode: 0o600 });
    f.restoreModes.push(newGitFile);
    chmodSync(newGitFile, 0o000);
    assert.equal(existsSync(adminA), true);

    try {
      const cli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
      assert.equal(cli.status, 1, cli.stderr || cli.stdout);
      const env = JSON.parse(cli.stdout) as {
        ok: boolean;
        data: { path: string; reason: string; next: string }[];
        error: { code: string; nextAction: string } | null;
      };
      assert.equal(env.ok, false);
      assert.equal(env.error?.code, "WORKTREE_ACTION_REQUIRED");
      const wtARow = env.data.find((row) => row.path === wtA);
      assert.ok(wtARow, "expected inventory row for wt-a");
      assert.equal(wtARow.reason, "recovery-required");
      assert.ok(wtARow.next.includes(builtInRecoveryGuide.branch4), wtARow.next);
      assert.ok(wtARow.next.includes("; cat "), wtARow.next);
      assert.equal(
        readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, targetBytes)).status,
        "ok",
      );
    } finally {
      chmodSync(newGitFile, 0o600);
    }

    // When admin is unverified and pins cannot be read (lstat error), stay admin-unverified (exit 0).
    const unreadablePinsScan = await scanOrphanJournal({
      repo: f.repo,
      commonBytes,
      registered: [
        {
          index: 1,
          entry: {
            id: "wt-a",
            path: wtA,
            raw: wtA,
            branch: "branch-wt-a",
            head: f.head,
            primary: false,
            pathValid: true,
            valid: true,
            locked: false,
            prunable: false,
          },
          canonicalTarget: wtA,
        },
      ],
      retry: "R",
      journalDir: f.journalDir,
      lockDir: f.lockDir,
      resolveAdmin: () => Promise.resolve({ ok: false, kind: "unknown", code: "EACCES" }),
      lstatBatch: () =>
        Promise.resolve([
          {
            status: "present",
            kind: "dir",
            dev: pins.pins.target.dev,
            ino: pins.pins.target.ino,
            birthtimeNs: pins.pins.target.birthtimeNs,
          },
          { status: "error", code: "EACCES" },
          {
            status: "present",
            kind: "dir",
            dev: pins.pins.admin.dev,
            ino: pins.pins.admin.ino,
            birthtimeNs: pins.pins.admin.birthtimeNs,
          },
        ]),
    });
    assert.equal(unreadablePinsScan.findings.length, 1);
    const [unreadableFinding] = unreadablePinsScan.findings;
    assert.ok(unreadableFinding !== undefined);
    assert.equal(unreadableFinding.kind, "admin-unverified");
    assert.equal(unreadableFinding.exitCode, 0);
  },
);

void test(
  "#635 r1: admin-unverified checks recordedAdminStat (admin replaced or deleted) and pins every target/.git/admin condition",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const isRoot = (process.geteuid?.() ?? process.getuid?.()) === 0;
    // capability: requires non-root euid so mode 000 blocks reading .git.
    if (isRoot) {
      t.skip("running as root bypasses mode 000 on .git");
      return;
    }

    // 1. CLI end-to-end: target and .git intact (.git mode 000), admin replaced at same path + non-UTF-8 peer -> Branch 4 (exit 1), record kept.
    await t.test(
      "CLI e2e: intact target/.git (mode 000) with admin replaced at same path + non-UTF-8 peer reports Branch 4 recovery-required (exit 1)",
      async () => {
        const f = makeFixture(t, "sr-635-adm-rep-");
        const commonBytes = utf8PathBytes(f.common);
        const wtA = join(f.trees, "wt-a");
        f.git("worktree", "add", "-b", "branch-adm-rep", wtA);
        const adminA = realpathSync(
          execFileSync("git", ["-C", wtA, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const targetBytes = utf8PathBytes(wtA);
        const adminBytes = utf8PathBytes(adminA);
        const pins = await captureCheckoutPins(targetBytes, adminBytes);
        assert.equal(pins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "issue-635-admin-replaced",
          commonBytes,
          canonicalTargetBytes: targetBytes,
          rawTargetBytes: targetBytes,
          canonicalAdminBytes: adminBytes,
          branch: "branch-adm-rep",
          headOid: f.head,
          pins: pins.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

        const addPeer = childProcess.spawnSync(
          "/bin/sh",
          ["-c", 'git worktree add --detach "$1/peer-$(printf "\\377\\376")"', "sh", f.trees],
          { cwd: f.repo, env: gitEnv, encoding: "utf8" },
        );
        assert.equal(addPeer.status, 0, addPeer.stderr);

        // Replace adminA at the exact same path (copy -> remove -> copy => new inode).
        const adminBackup = join(f.root, "admin-copy");
        cpSync(adminA, adminBackup, { recursive: true });
        rmSync(adminA, { recursive: true, force: true });
        cpSync(adminBackup, adminA, { recursive: true });
        rmSync(adminBackup, { recursive: true, force: true });

        // Keep target and .git intact, make .git mode 000 so resolveAdmin returns unknown.
        const gitFile = join(wtA, ".git");
        f.restoreModes.push(gitFile);
        chmodSync(gitFile, 0o000);
        try {
          const cli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
          assert.equal(cli.status, 1, cli.stderr || cli.stdout);
          const env = JSON.parse(cli.stdout) as {
            ok: boolean;
            data: { path: string; reason: string; next: string }[];
            error: { code: string } | null;
          };
          assert.equal(env.ok, false);
          assert.equal(env.error?.code, "WORKTREE_ACTION_REQUIRED");
          const wtARow = env.data.find((row) => row.path === wtA);
          assert.ok(wtARow, "expected inventory row for wt-a");
          assert.equal(wtARow.reason, "recovery-required");
          assert.ok(wtARow.next.includes(builtInRecoveryGuide.branch4), wtARow.next);
          assert.ok(wtARow.next.includes("; cat "), wtARow.next);
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, targetBytes)).status,
            "ok",
          );
        } finally {
          chmodSync(gitFile, 0o600);
        }
      },
    );

    // 2. CLI end-to-end: target and .git intact (.git mode 000), admin deleted + non-UTF-8 peer -> recovery-required (exit 1), record kept.
    await t.test(
      "CLI e2e: intact target/.git (mode 000) with admin deleted + non-UTF-8 peer reports recovery-required (exit 1) and keeps record",
      async () => {
        const f = makeFixture(t, "sr-635-adm-del-");
        const commonBytes = utf8PathBytes(f.common);
        const wtA = join(f.trees, "wt-a");
        f.git("worktree", "add", "-b", "branch-adm-del", wtA);
        const adminA = realpathSync(
          execFileSync("git", ["-C", wtA, "rev-parse", "--path-format=absolute", "--git-dir"], {
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          })
            .toString()
            .trim(),
        );
        const targetBytes = utf8PathBytes(wtA);
        const adminBytes = utf8PathBytes(adminA);
        const pins = await captureCheckoutPins(targetBytes, adminBytes);
        assert.equal(pins.ok, true);

        const rec = createDispatchRecord({
          attemptId: "issue-635-admin-deleted",
          commonBytes,
          canonicalTargetBytes: targetBytes,
          rawTargetBytes: targetBytes,
          canonicalAdminBytes: adminBytes,
          branch: "branch-adm-del",
          headOid: f.head,
          pins: pins.pins,
        });
        assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

        const addPeer = childProcess.spawnSync(
          "/bin/sh",
          ["-c", 'git worktree add --detach "$1/peer-$(printf "\\377\\376")"', "sh", f.trees],
          { cwd: f.repo, env: gitEnv, encoding: "utf8" },
        );
        assert.equal(addPeer.status, 0, addPeer.stderr);

        rmSync(adminA, { recursive: true, force: true });
        const gitFile = join(wtA, ".git");
        f.restoreModes.push(gitFile);
        chmodSync(gitFile, 0o000);
        try {
          const cli = runInventoryCli(f.repo, { XDG_STATE_HOME: f.stateDir });
          assert.equal(cli.status, 1, cli.stderr || cli.stdout);
          const env = JSON.parse(cli.stdout) as {
            ok: boolean;
            data: { path: string; reason: string; next: string }[];
            error: { code: string } | null;
          };
          assert.equal(env.ok, false);
          assert.equal(env.error?.code, "WORKTREE_ACTION_REQUIRED");
          const wtARow = env.data.find((row) => row.path === wtA);
          assert.ok(wtARow, "expected inventory row for wt-a");
          assert.equal(wtARow.reason, "recovery-required");
          assert.ok(wtARow.next.includes("; cat "), wtARow.next);
          assert.equal(
            readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, targetBytes)).status,
            "ok",
          );
        } finally {
          chmodSync(gitFile, 0o600);
        }
      },
    );

    // 3. Individual pin-condition tests on scanOrphanJournal when admin is unverified.
    await t.test("scanOrphanJournal pin-gate matrix when admin is unverified", async () => {
      const f = makeFixture(t, "sr-635-pins-");
      const commonBytes = utf8PathBytes(f.common);
      const wtA = join(f.trees, "wt-a");
      f.git("worktree", "add", "-b", "branch-pins", wtA);
      const adminA = realpathSync(
        execFileSync("git", ["-C", wtA, "rev-parse", "--path-format=absolute", "--git-dir"], {
          env: gitEnv,
          stdio: ["ignore", "pipe", "pipe"],
        })
          .toString()
          .trim(),
      );
      const targetBytes = utf8PathBytes(wtA);
      const adminBytes = utf8PathBytes(adminA);
      const pins = await captureCheckoutPins(targetBytes, adminBytes);
      assert.equal(pins.ok, true);

      const rec = createDispatchRecord({
        attemptId: "issue-635-pin-matrix",
        commonBytes,
        canonicalTargetBytes: targetBytes,
        rawTargetBytes: targetBytes,
        canonicalAdminBytes: adminBytes,
        branch: "branch-pins",
        headOid: f.head,
        pins: pins.pins,
      });
      assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

      const matchTarget = {
        status: "present" as const,
        kind: "dir" as const,
        dev: pins.pins.target.dev,
        ino: pins.pins.target.ino,
        birthtimeNs: pins.pins.target.birthtimeNs,
      };
      const replacedTarget = {
        ...matchTarget,
        ino: String(BigInt(pins.pins.target.ino) + 1n),
      };
      const matchGit = {
        status: "present" as const,
        kind: "file" as const,
        dev: pins.pins.gitFile.dev,
        ino: pins.pins.gitFile.ino,
        birthtimeNs: pins.pins.gitFile.birthtimeNs,
      };
      const replacedGit = {
        ...matchGit,
        ino: String(BigInt(pins.pins.gitFile.ino) + 1n),
      };
      const matchAdmin = {
        status: "present" as const,
        kind: "dir" as const,
        dev: pins.pins.admin.dev,
        ino: pins.pins.admin.ino,
        birthtimeNs: pins.pins.admin.birthtimeNs,
      };
      const replacedAdmin = {
        ...matchAdmin,
        ino: String(BigInt(pins.pins.admin.ino) + 1n),
      };
      const errStat = { status: "error" as const, code: "EACCES" };
      const missingStat = { status: "missing" as const };

      const runWithStats = async (
        stats: readonly [
          typeof matchTarget | typeof errStat | typeof missingStat,
          typeof matchGit | typeof errStat | typeof missingStat,
          typeof matchAdmin | typeof errStat | typeof missingStat,
        ],
      ) =>
        scanOrphanJournal({
          repo: f.repo,
          commonBytes,
          registered: [
            {
              index: 1,
              entry: {
                id: "wt-a",
                path: wtA,
                raw: wtA,
                branch: "branch-pins",
                head: f.head,
                primary: false,
                pathValid: true,
                valid: true,
                locked: false,
                prunable: false,
              },
              canonicalTarget: wtA,
            },
          ],
          retry: "R",
          journalDir: f.journalDir,
          lockDir: f.lockDir,
          resolveAdmin: () => Promise.resolve({ ok: false, kind: "unknown", code: "EACCES" }),
          lstatBatch: () => Promise.resolve(stats),
        });

      // Every readable pin matches -> admin-unverified (exit 0).
      {
        const scan = await runWithStats([matchTarget, matchGit, matchAdmin]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "admin-unverified");
        assert.equal(finding.exitCode, 0);
      }

      // Target pin error (EACCES), .git and admin match -> admin-unverified (exit 0).
      {
        const scan = await runWithStats([errStat, matchGit, matchAdmin]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "admin-unverified");
        assert.equal(finding.exitCode, 0);
      }

      // Admin pin error (EACCES), target and .git match -> admin-unverified (exit 0).
      {
        const scan = await runWithStats([matchTarget, matchGit, errStat]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "admin-unverified");
        assert.equal(finding.exitCode, 0);
      }

      // Target replaced with .git pin unreadable (EACCES) and admin intact -> Branch 4 recovery-required (exit 1).
      {
        const scan = await runWithStats([replacedTarget, errStat, matchAdmin]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "recovery-required");
        assert.equal(finding.branch, 4);
        assert.equal(finding.exitCode, 1);
      }

      // .git replaced with target and admin intact -> Branch 4 recovery-required (exit 1).
      {
        const scan = await runWithStats([matchTarget, replacedGit, matchAdmin]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "recovery-required");
        assert.equal(finding.branch, 4);
        assert.equal(finding.exitCode, 1);
      }

      // Target pin error (EACCES) with .git changed and admin intact -> Branch 4 recovery-required (exit 1).
      {
        const scan = await runWithStats([errStat, replacedGit, matchAdmin]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "recovery-required");
        assert.equal(finding.branch, 4);
        assert.equal(finding.exitCode, 1);
      }

      // Admin replaced (new inode) with target and .git intact -> Branch 4 recovery-required (exit 1).
      {
        const scan = await runWithStats([matchTarget, matchGit, replacedAdmin]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "recovery-required");
        assert.equal(finding.branch, 4);
        assert.equal(finding.exitCode, 1);
      }

      // Admin missing while still registered with target and .git intact -> Branch 4 recovery-required (exit 1).
      {
        const scan = await runWithStats([matchTarget, matchGit, missingStat]);
        assert.equal(scan.findings.length, 1);
        const [finding] = scan.findings;
        assert.ok(finding !== undefined);
        assert.equal(finding.kind, "recovery-required");
        assert.equal(finding.branch, 4);
        assert.equal(finding.exitCode, 1);
      }
    });
  },
);

void test(
  "r1 blocking #2 (F27/B13): missing, symlinked, or regular-file admin with new target/.git inodes must hit Branch 4 (not superseded)",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const f = makeFixture(t, "sr-r1-b2-");
    const commonBytes = utf8PathBytes(f.common);
    const admission = createLinuxAdmissionProvider({ lockDir: f.lockDir });

    for (const adminCase of ["enoent", "symlink", "file"] as const) {
      await t.test(
        "admin " + adminCase + " stays Branch 4 and retains dispatched-*.json",
        async () => {
          const wt = join(f.trees, "wt-admin-" + adminCase);
          f.git("worktree", "add", "-b", "branch-" + adminCase, wt);
          const adminPath = realpathSync(
            execFileSync("git", ["-C", wt, "rev-parse", "--path-format=absolute", "--git-dir"], {
              env: gitEnv,
              stdio: ["ignore", "pipe", "pipe"],
            })
              .toString()
              .trim(),
          );
          const tBytes = utf8PathBytes(wt);
          const aBytes = utf8PathBytes(adminPath);
          const oldPins = await captureCheckoutPins(tBytes, aBytes);
          assert.equal(oldPins.ok, true);

          const rec = createDispatchRecord({
            attemptId: "r1-b2-" + adminCase,
            commonBytes,
            canonicalTargetBytes: tBytes,
            rawTargetBytes: tBytes,
            canonicalAdminBytes: aBytes,
            branch: "branch-" + adminCase,
            headOid: f.head,
            pins: oldPins.pins,
          });
          assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

          // Replace target dir + .git with new inodes, and corrupt admin according to case.
          rmSync(wt, { recursive: true, force: true });
          mkdirSync(wt, { mode: 0o700 });
          writeFileSync(join(wt, ".git"), "gitdir: " + adminPath + "\n", { mode: 0o600 });
          rmSync(adminPath, { recursive: true, force: true });
          if (adminCase === "symlink") {
            const decoy = join(f.root, "decoy-admin-" + adminCase);
            mkdirSync(decoy, { mode: 0o700 });
            symlinkSync(decoy, adminPath);
          } else if (adminCase === "file") {
            writeFileSync(adminPath, "not a directory\n", { mode: 0o600 });
          }

          const hold = await admission.acquire(
            [pathAdmissionKey(commonBytes, tBytes), adminAdmissionKey(commonBytes, aBytes)],
            "exclusive",
            performance.now() + 2000,
          );
          assert.ok(hold);
          try {
            const res = await reconcileJournalUnderAdmission({
              repo: f.repo,
              commonBytes,
              canonicalTargetBytes: tBytes,
              registered: true,
              liveAdminBytes: aBytes,
              admission,
              hold,
              journalDir: f.journalDir,
            });
            assert.equal(res.outcome, "recovery-required");
            assert.equal(res.branch, 4);
            assert.equal(res.exitCode, 1);
            // dispatched-*.json MUST be retained, never deleted.
            assert.equal(
              readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, tBytes)).status,
              "ok",
            );
          } finally {
            await admission.release(hold);
          }
        },
      );
    }
  },
);

void test(
  "#634: moved admin directory keeping its inode with recreated target and .git stays Branch 4 (not superseded) and keeps record",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const f = makeFixture(t, "sr-634-");
    const commonBytes = utf8PathBytes(f.common);
    const admission = createLinuxAdmissionProvider({ lockDir: f.lockDir });

    const wt = join(f.trees, "wt-moved-admin");
    f.git("worktree", "add", "-b", "branch-moved-admin", wt);
    const oldAdmin = realpathSync(
      execFileSync("git", ["-C", wt, "rev-parse", "--path-format=absolute", "--git-dir"], {
        env: gitEnv,
        stdio: ["ignore", "pipe", "pipe"],
      })
        .toString()
        .trim(),
    );
    const tBytes = utf8PathBytes(wt);
    const oldAdminBytes = utf8PathBytes(oldAdmin);
    const oldPins = await captureCheckoutPins(tBytes, oldAdminBytes);
    assert.equal(oldPins.ok, true);

    const rec = createDispatchRecord({
      attemptId: "issue-634-moved-admin",
      commonBytes,
      canonicalTargetBytes: tBytes,
      rawTargetBytes: tBytes,
      canonicalAdminBytes: oldAdminBytes,
      branch: "branch-moved-admin",
      headOid: f.head,
      pins: oldPins.pins,
    });
    assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

    // Move the admin directory to a new path (preserving dev/ino/birthtimeNs),
    // recreate target and .git inodes, and point .git to the moved admin path.
    const movedAdmin = join(dirname(oldAdmin), basename(oldAdmin) + "-moved");
    renameSync(oldAdmin, movedAdmin);
    rmSync(wt, { recursive: true, force: true });
    mkdirSync(wt, { mode: 0o700 });
    writeFileSync(join(wt, ".git"), "gitdir: " + movedAdmin + "\n", { mode: 0o600 });
    const movedAdminBytes = utf8PathBytes(movedAdmin);

    const hold = await admission.acquire(
      [pathAdmissionKey(commonBytes, tBytes), adminAdmissionKey(commonBytes, movedAdminBytes)],
      "exclusive",
      performance.now() + 2000,
    );
    assert.ok(hold);
    try {
      const res = await reconcileJournalUnderAdmission({
        repo: f.repo,
        commonBytes,
        canonicalTargetBytes: tBytes,
        registered: true,
        liveAdminBytes: movedAdminBytes,
        admission,
        hold,
        journalDir: f.journalDir,
      });
      assert.equal(res.outcome, "recovery-required");
      assert.equal(res.branch, 4);
      assert.equal(res.exitCode, 1);
      // dispatched-*.json MUST be retained, never deleted.
      assert.equal(
        readDispatchRecord(dispatchRecordPath(f.journalDir, commonBytes, tBytes)).status,
        "ok",
      );
    } finally {
      await admission.release(hold);
    }
  },
);

void test(
  "F25: journal lstat runs in a bounded, witnessed helper so a stalled mount cannot hang inventory",
  { skip: process.platform !== "linux" },
  async (t) => {
    // capability: requires util-linux flock at /usr/bin/flock or /bin/flock.
    if (resolveFlock() === undefined) {
      t.skip("util-linux flock unavailable");
      return;
    }
    const f = makeFixture(t, "sr-f25-");
    const commonBytes = utf8PathBytes(f.common);
    const targetBytes = utf8PathBytes(f.topic);
    const adminBytes = utf8PathBytes(f.admin);
    const pins = await captureCheckoutPins(targetBytes, adminBytes);
    assert.equal(pins.ok, true);

    const rec = createDispatchRecord({
      attemptId: "f25-stalled",
      commonBytes,
      canonicalTargetBytes: targetBytes,
      rawTargetBytes: targetBytes,
      canonicalAdminBytes: adminBytes,
      branch: "topic",
      headOid: f.head,
      pins: pins.pins,
    });
    assert.equal(writeDispatchRecord(f.journalDir, rec).ok, true);

    // 1. Active stalled-repo-<sha>-*.lock blocks explicit orphan journal helper fast without hanging.
    const scope = repoWitnessScope(commonBytes);
    const stalledFile = join(f.witnessDir, "stalled-" + scope + "-99999-1-abcd.lock");
    const holder = await spawnFlockHolder(t, stalledFile, "exclusive");
    try {
      const witness = createLinuxStallWitness({ witnessDir: f.witnessDir });
      let lstatInvoked = false;
      const res = await checkExplicitOrphanJournal({
        repo: f.repo,
        commonBytes,
        rawTargetBytes: targetBytes,
        journalDir: f.journalDir,
        witness,
        lstatBatch: () => {
          lstatInvoked = true;
          return Promise.resolve([]);
        },
      });
      assert.equal(holder.alive(), true);
      assert.equal(res.outcome, "inspection-timeout");
      assert.equal(res.exitCode, 0);
      assert.equal(lstatInvoked, false);

      // Inventory under stalled repo witness fails fast with inspection-timeout (exit 0), never hangs.
      const rows = await inventory({
        repo: f.repo,
        cwd: f.repo,
        ownership: "none",
        refs: [],
        patterns: [],
        journalDir: f.journalDir,
        lockDir: f.lockDir,
        stallWitness: witness,
      });
      assert.equal(holder.alive(), true);
      assert.ok(rows.length >= 1);
      assert.ok(rows.every((row) => row.reason === "inspection-timeout"));
    } finally {
      await holder.stop();
    }

    // 2. When journalLstat throws/times out, inventory keeps inspection-timeout (exit 0), never COMMAND_FAILED.
    const timeoutRows = await inventory({
      repo: f.repo,
      cwd: f.repo,
      ownership: "none",
      refs: [],
      patterns: [],
      defaultBranch: "main",
      journalDir: f.journalDir,
      lockDir: f.lockDir,
      journalLstat: () => Promise.reject(new Error("Inspection failed or exceeded its deadline")),
    });
    const topicRow = timeoutRows.find((row) => row.path === f.topic);
    assert.ok(topicRow);
    assert.equal(topicRow.reason, "inspection-timeout");

    // 3. r1 follow-up #3 (F25): scanOrphanJournal surfaces canonicalize stalls/timeouts as
    // inspection-timeout (exit 0) instead of unregistered recovery-required, and honors witness option.
    const canonTimeoutScan = await scanOrphanJournal({
      repo: f.repo,
      commonBytes,
      registered: [
        {
          index: 1,
          entry: {
            id: "topic",
            path: f.topic,
            raw: f.topic,
            branch: "topic",
            head: f.head,
            primary: false,
            pathValid: true,
            valid: true,
            locked: false,
            prunable: false,
          },
          // Omit canonicalTarget so scanOrphanJournal must canonicalize entry.raw.
        },
      ],
      retry: "R",
      journalDir: f.journalDir,
      lockDir: f.lockDir,
      canonicalizeTarget: () => Promise.reject(new Error("canonicalize timed out")),
    });
    assert.equal(canonTimeoutScan.findings.length, 1);
    const [canonFinding] = canonTimeoutScan.findings;
    assert.ok(canonFinding !== undefined);
    assert.equal(canonFinding.kind, "stat-timeout");
    assert.equal(canonFinding.reason, "inspection-timeout");
    assert.equal(canonFinding.exitCode, 0);

    // Explicit witness option on scanOrphanJournal blocks canonicalize/lstat when stalled witness is held.
    const holder2 = await spawnFlockHolder(t, stalledFile, "exclusive");
    try {
      const witness2 = createLinuxStallWitness({ witnessDir: f.witnessDir });
      let canonCalled = false;
      let lstatCalled = false;
      const stalledScan = await scanOrphanJournal({
        repo: f.repo,
        commonBytes,
        registered: [
          {
            index: 1,
            entry: {
              id: "topic",
              path: f.topic,
              raw: f.topic,
              branch: "topic",
              head: f.head,
              primary: false,
              pathValid: true,
              valid: true,
              locked: false,
              prunable: false,
            },
          },
        ],
        retry: "R",
        journalDir: f.journalDir,
        lockDir: f.lockDir,
        witness: witness2,
        canonicalizeTarget: () => {
          canonCalled = true;
          return Promise.resolve({ ok: true, canonical: targetBytes, existed: true });
        },
        lstatBatch: () => {
          lstatCalled = true;
          return Promise.resolve([]);
        },
      });
      assert.equal(holder2.alive(), true);
      assert.equal(canonCalled, false);
      assert.equal(lstatCalled, false);
      assert.equal(stalledScan.findings.length, 1);
      const [stalledFinding] = stalledScan.findings;
      assert.ok(stalledFinding !== undefined);
      assert.equal(stalledFinding.kind, "stat-timeout");
      assert.equal(stalledFinding.reason, "inspection-timeout");
      assert.equal(stalledFinding.exitCode, 0);
    } finally {
      await holder2.stop();
    }

    // 4. Missing flock degrades probeAdmissionHeld to "unknown" while intact Branch 1 stays exit 0.
    const noFlockProbe = await probeAdmissionHeld(
      [pathAdmissionKey(commonBytes, targetBytes), adminAdmissionKey(commonBytes, adminBytes)],
      { lockDir: f.lockDir, flock: null },
    );
    assert.equal(noFlockProbe, "unknown");
    const noFlockRows = await inventory({
      repo: f.repo,
      cwd: f.repo,
      ownership: "none",
      refs: [],
      patterns: [],
      defaultBranch: "main",
      journalDir: f.journalDir,
      lockDir: f.lockDir,
      admissionProbe: (keys) => probeAdmissionHeld(keys, { lockDir: f.lockDir, flock: null }),
    });
    assert.equal(
      noFlockRows.some((row) => row.reason === "recovery-required"),
      false,
    );
  },
);

void test(
  "Unusable environments: inventory stays ok (degraded) or documented Keep — never COMMAND_FAILED or hang",
  { skip: process.platform !== "linux" },
  async (t) => {
    const f = makeFixture(t, "sr-unusable-");
    const isRoot = (process.geteuid?.() ?? process.getuid?.()) === 0;
    const commonBytes = utf8PathBytes(f.common);
    const commonHash = hashPathBytes(commonBytes);

    function assertCliDegradedOk(extraEnv: NodeJS.ProcessEnv, label: string) {
      const cli = runInventoryCli(f.repo, extraEnv);
      assert.equal(cli.status, 0, label + ": " + (cli.stderr || cli.stdout));
      const envelope = JSON.parse(cli.stdout) as {
        ok: boolean;
        data: { verdict: string; reason: string }[];
        error: { code: string; message: string } | null;
      };
      assert.equal(envelope.ok, true, label);
      assert.equal(envelope.error, null, label);
      assert.equal(envelope.data.length, 2, label);
      assert.equal(envelope.data[0]?.reason, "primary-checkout", label);
    }

    // 1. State dir unset (XDG_STATE_HOME="" and HOME="").
    await t.test("state dir unset degrades cleanly", async () => {
      const scan = await scanOrphanJournal({
        repo: f.repo,
        commonBytes,
        registered: [],
        retry: "R",
        env: { AGENT_EVIDENCE_ROOT_WITHIN: f.root },
      });
      assert.equal(scan.degraded, true);
      assert.equal(scan.degradeReason, "journal-dir-unset");
      assertCliDegradedOk({ XDG_STATE_HOME: "", HOME: "" }, "unset state dir");
    });

    // 2. State dir is a regular file.
    await t.test("state dir is a regular file degrades cleanly", () => {
      const fileState = join(f.root, "state-is-file");
      writeFileSync(fileState, "not a dir", { mode: 0o600 });
      assertCliDegradedOk({ XDG_STATE_HOME: fileState }, "state dir is file");
    });

    // 3. Regular file ancestor (<state>/swarmready is a regular file, and journal itself is a file).
    await t.test("regular file ancestor degrades cleanly", () => {
      const stateWithFileAncestor = join(f.root, "state-file-ancestor");
      mkdirSync(stateWithFileAncestor, { mode: 0o700 });
      writeFileSync(join(stateWithFileAncestor, "swarmready"), "file", { mode: 0o600 });
      assertCliDegradedOk({ XDG_STATE_HOME: stateWithFileAncestor }, "file ancestor");

      const stateWithJournalFile = join(f.root, "state-journal-file");
      mkdirSync(join(stateWithJournalFile, "swarmready"), { recursive: true, mode: 0o700 });
      writeFileSync(join(stateWithJournalFile, "swarmready", "journal"), "file", { mode: 0o600 });
      assertCliDegradedOk({ XDG_STATE_HOME: stateWithJournalFile }, "journal path is file");
    });

    // 4. Mode 000 on state dir and on journal dir.
    await t.test("mode 000 degrades cleanly", (st) => {
      // capability: requires non-root euid so mode 000 blocks directory traversal.
      if (isRoot) {
        st.skip("running as root bypasses mode 000");
        return;
      }
      const zeroState = join(f.root, "state-000");
      mkdirSync(zeroState, { mode: 0o700 });
      f.restoreModes.push(zeroState);
      chmodSync(zeroState, 0o000);
      try {
        assertCliDegradedOk({ XDG_STATE_HOME: zeroState }, "mode 000 state dir");
      } finally {
        chmodSync(zeroState, 0o700);
      }

      const zeroJournalState = join(f.root, "state-journal-000");
      const zeroJournal = join(zeroJournalState, "swarmready", "journal");
      mkdirSync(zeroJournal, { recursive: true, mode: 0o700 });
      f.restoreModes.push(zeroJournal);
      chmodSync(zeroJournal, 0o000);
      try {
        assertCliDegradedOk({ XDG_STATE_HOME: zeroJournalState }, "mode 000 journal dir");
      } finally {
        chmodSync(zeroJournal, 0o700);
      }
    });

    // 5. Read-only journal dir (0500 mode AND read-only mount via dirCheck).
    await t.test("read-only journal dir and ro mount degrade cleanly", async (st) => {
      const roMountScan = await scanOrphanJournal({
        repo: f.repo,
        commonBytes,
        registered: [],
        retry: "R",
        journalDir: f.journalDir,
        dirCheck: {
          readFdinfo: () => "mnt_id:\t999\n",
          readMountinfo: () => "999 1 8:1 / /var/state ro,relatime - ext4 /dev/sda1 ro\n",
        },
      });
      assert.equal(roMountScan.degraded, true);
      assert.equal(roMountScan.degradeReason, "journal-dir-readonly");

      const roMountRows = await inventory({
        repo: f.repo,
        cwd: f.repo,
        ownership: "none",
        refs: [],
        patterns: [],
        defaultBranch: "main",
        journalDir: f.journalDir,
        journalDirCheck: {
          readFdinfo: () => "mnt_id:\t999\n",
          readMountinfo: () => "999 1 8:1 / /var/state ro,relatime - ext4 /dev/sda1 ro\n",
        },
      });
      assert.equal(roMountRows.length, 2);
      assert.equal(roMountRows[0]?.reason, "primary-checkout");

      if (!isRoot) {
        const roState = join(f.root, "state-ro");
        const roJournal = join(roState, "swarmready", "journal");
        mkdirSync(roJournal, { recursive: true, mode: 0o700 });
        f.restoreModes.push(roJournal);
        chmodSync(roJournal, 0o500);
        try {
          assertCliDegradedOk({ XDG_STATE_HOME: roState }, "mode 0500 journal dir");
        } finally {
          chmodSync(roJournal, 0o700);
        }
      } else {
        st.diagnostic("skipping 0500 permission sub-check under root");
      }
    });

    // 6. Symlink at journal dir and at repo journal dir.
    await t.test("symlinked journal dir and repo journal dir degrade cleanly", () => {
      const symTarget = join(f.root, "real-journal-target");
      mkdirSync(symTarget, { mode: 0o700 });
      const symState = join(f.root, "state-sym-journal");
      mkdirSync(join(symState, "swarmready"), { recursive: true, mode: 0o700 });
      symlinkSync(symTarget, join(symState, "swarmready", "journal"));
      assertCliDegradedOk({ XDG_STATE_HOME: symState }, "symlink journal dir");

      const symRepoState = join(f.root, "state-sym-repo");
      const symRepoJournal = join(symRepoState, "swarmready", "journal");
      mkdirSync(symRepoJournal, { recursive: true, mode: 0o700 });
      symlinkSync(symTarget, join(symRepoJournal, commonHash));
      assertCliDegradedOk({ XDG_STATE_HOME: symRepoState }, "symlink repo journal dir");
    });

    // 7. State dir under /tmp.
    await t.test("state dir under /tmp degrades cleanly", () => {
      const tmpState = mkdtempSync(join("/tmp", "sr-s3-tmp-"));
      t.after(() => rmSync(tmpState, { recursive: true, force: true }));
      assertCliDegradedOk({ XDG_STATE_HOME: tmpState }, "/tmp state dir");
    });

    // 8. Very long state path (ENAMETOOLONG).
    await t.test("very long state path degrades cleanly", () => {
      const longState = join(
        f.root,
        "a".repeat(200),
        "b".repeat(200),
        "c".repeat(200),
        "d".repeat(200),
        "e".repeat(200),
      ).repeat(5);
      assertCliDegradedOk({ XDG_STATE_HOME: longState }, "very long state path");
    });

    // 9-13. Corrupt, truncated, foreign-owned, wrong-mode, symlink, and FIFO records -> documented Keep recovery-required (never COMMAND_FAILED or hang).
    await t.test(
      "corrupt, truncated, foreign-owned, wrong-mode, symlink, and FIFO records produce recovery-required Keep (never COMMAND_FAILED)",
      async () => {
        const badState = join(f.root, "state-bad-records");
        const badJournalRoot = join(badState, "swarmready", "journal");
        const repoDirCheck = ensureRepoJournalDirectory(badJournalRoot, commonBytes);
        assert.equal(repoDirCheck.ok, true);
        const repoJournal = repoDirCheck.canonical;

        const cases: { name: string; setup: (filePath: string) => void }[] = [
          {
            name: "corrupt JSON",
            setup: (p) => writeFileSync(p, '{"schema":1,"status":"bad"}\n', { mode: 0o600 }),
          },
          {
            name: "truncated JSON",
            setup: (p) => writeFileSync(p, '{"schema":1,"status":"remove-', { mode: 0o600 }),
          },
          {
            name: "wrong mode 0644",
            setup: (p) => {
              writeFileSync(p, "{}\n", { mode: 0o600 });
              chmodSync(p, 0o644);
            },
          },
          {
            name: "wrong mode 0000",
            setup: (p) => {
              writeFileSync(p, "{}\n", { mode: 0o600 });
              chmodSync(p, 0o000);
            },
          },
          {
            name: "symlink record",
            setup: (p) => symlinkSync(join(f.root, "nonexistent-target"), p),
          },
          {
            name: "FIFO record (must not hang)",
            setup: (p) => {
              const mk = childProcess.spawnSync("mkfifo", ["-m", "0600", p]);
              if (mk.status !== 0) writeFileSync(p, "fallback-corrupt", { mode: 0o600 });
            },
          },
        ];

        for (const [i, item] of cases.entries()) {
          const hash = String(i + 1).padStart(64, "0");
          const recPath = join(repoJournal, "dispatched-" + hash + ".json");
          item.setup(recPath);
          try {
            const cli = runInventoryCli(f.repo, { XDG_STATE_HOME: badState });
            assert.equal(cli.status, 1, item.name + ": " + cli.stdout);
            const env = JSON.parse(cli.stdout) as {
              ok: boolean;
              data: { reason: string; next: string }[];
              error: { code: string } | null;
            };
            assert.equal(env.ok, false, item.name);
            assert.ok(env.error !== null, item.name);
            assert.equal(env.error.code, "WORKTREE_ACTION_REQUIRED", item.name);
            assert.notEqual(env.error.code, "COMMAND_FAILED", item.name);
            assert.ok(
              env.data.some((row) => row.reason === "recovery-required"),
              item.name,
            );
          } finally {
            try {
              chmodSync(recPath, 0o600);
            } catch {
              // Ignore symlink/FIFO chmod.
            }
            rmSync(recPath, { force: true });
          }
        }

        // Foreign-owned record via euid override (non-root cannot chown).
        const foreignHash = "a".repeat(64);
        const foreignPath = join(repoJournal, "dispatched-" + foreignHash + ".json");
        writeFileSync(foreignPath, "{}\n", { mode: 0o600 });
        try {
          const realUid = process.geteuid?.() ?? 1000;
          let callCount = 0;
          // First two calls verify journalRoot and repoJournal (dir owner = realUid);
          // third call reads the record and sees foreign owner.
          const rows = await inventory({
            repo: f.repo,
            cwd: f.repo,
            ownership: "none",
            refs: [],
            patterns: [],
            defaultBranch: "main",
            journalDir: badJournalRoot,
            journalDirCheck: {
              euid: () => (++callCount <= 2 ? realUid : realUid + 1),
            },
          });
          const recRow = rows.find((row) => row.reason === "recovery-required");
          assert.ok(recRow, "foreign-owned record must produce recovery-required Keep");
          assert.ok(recRow.next.startsWith("ls -la "), recRow.next);
          assert.ok(!recRow.next.includes("cat "), recRow.next);
        } finally {
          rmSync(foreignPath, { force: true });
        }
      },
    );
  },
);
