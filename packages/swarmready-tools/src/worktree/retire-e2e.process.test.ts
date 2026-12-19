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
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { childProcess } from "../test/worktree-process.ts";
import {
  adminAdmissionKey,
  createLinuxAdmissionProvider,
  pathAdmissionKey,
  probeAdmissionHeld,
} from "./admission.ts";
import { advisoryCachePath, readAdvisoryCache } from "./advisory.ts";
import { reasonExit, rowsError } from "./contract.ts";
import type { Forge, Observation } from "./forge.ts";
import { inventory } from "./inventory.ts";
import { utf8PathBytes } from "./journal.ts";
import { createLinuxProcessMountProvider } from "./process-mount.ts";
import { retire, type RetireEnvironment, type RetireRuntimeOverrides } from "./retire.ts";

const cliPath = join(import.meta.dirname, "../cli.ts");
const { execFileSync, spawnSync } = childProcess;

const baseEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
delete baseEnv.SWARMREADY_NODE;
delete baseEnv.SWARMREADY_PACKAGE_ROOT;
delete baseEnv.SWARMREADY_LAUNCHER_NODE;

function nonTmpRoot(): string {
  const state = process.env.XDG_STATE_HOME;
  if (state !== undefined && state !== "" && !state.startsWith("/tmp")) {
    mkdirSync(state, { recursive: true, mode: 0o700 });
    return state;
  }
  const fallback = join(homedir(), ".local", "state");
  mkdirSync(fallback, { recursive: true, mode: 0o700 });
  return fallback;
}

const baseMountinfo = [
  "20 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw",
  "21 20 0:4 / /proc rw,nosuid,nodev,noexec,relatime - proc proc rw",
].join("\n");

function first<T>(items: readonly T[], label?: string): T {
  const item = items[0];
  assert.ok(item !== undefined, label ?? "expected at least one item");
  return item;
}

function idleProcessMount() {
  return createLinuxProcessMountProvider({
    readMountinfo: () => baseMountinfo,
    processSource: () => ({
      paths: [],
      complete: true,
      partial: false,
      match: () => ({ active: false, exposed: false }),
    }),
  });
}

function ageRecursive(dir: string, past: Date): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) ageRecursive(full, past);
    else utimesSync(full, past, past);
  }
  utimesSync(dir, past, past);
}

function ageTree(rootDir: string, adminDir: string, ageHours = 48): void {
  const past = new Date(Date.now() - ageHours * 3600 * 1000);
  ageRecursive(rootDir, past);
  ageRecursive(adminDir, past);
}

interface RepoFixture {
  readonly root: string;
  readonly remote: string;
  readonly repo: string;
  readonly common: string;
  readonly head: string;
  readonly lockDir: string;
  readonly journalDir: string;
  readonly advisoryDir: string;
  readonly configDir: string;
  readonly env: RetireEnvironment;
  git(cwd: string, ...args: string[]): string;
  addDetached(name: string, ref?: string): { target: string; admin: string };
  addBranch(name: string, branch: string): { target: string; admin: string; head: string };
  baseFlags(extra?: string[]): string[];
  baseOverrides(extra?: Partial<RetireRuntimeOverrides>): RetireRuntimeOverrides;
}

function makeFixture(t: TestContext): RepoFixture {
  const root = realpathSync(mkdtempSync(join(nonTmpRoot(), "w6s5-2-e2e-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, "origin.git");
  const repo = join(root, "repo");
  const lockDir = join(root, "locks");
  const journalDir = join(root, "journal");
  const advisoryDir = join(root, "state", "swarmready");
  const configDir = join(root, "config", "swarmready");
  mkdirSync(lockDir, { mode: 0o700 });
  mkdirSync(journalDir, { mode: 0o700 });
  mkdirSync(advisoryDir, { recursive: true, mode: 0o700 });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", args, { cwd, env: baseEnv, encoding: "utf8" }).trim();

  git(root, "init", "--bare", "-q", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", repo);
  writeFileSync(join(repo, "README.md"), "hello\n");
  git(repo, "add", "README.md");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "-q",
    "-m",
    "init",
  );
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");
  const head = git(repo, "rev-parse", "HEAD");
  const common = realpathSync(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"));

  const env: RetireEnvironment = {
    platform: "linux",
    runtime: { argv0: process.execPath, versions: { node: process.versions.node } },
    execPath: process.execPath,
    cwd: repo,
    script: cliPath,
    packageRoot: undefined,
    launcherNode: undefined,
    env: {
      ...baseEnv,
      XDG_STATE_HOME: join(root, "state"),
      XDG_CONFIG_HOME: join(root, "config"),
    },
  };

  const addDetached = (name: string, ref = "HEAD") => {
    const wt = join(root, name);
    git(repo, "worktree", "add", "-q", "--detach", wt, ref);
    const target = realpathSync(wt);
    const admin = realpathSync(git(target, "rev-parse", "--absolute-git-dir"));
    ageTree(target, admin);
    return { target, admin };
  };

  const addBranch = (name: string, branch: string) => {
    const wt = join(root, name);
    git(repo, "worktree", "add", "-q", "-b", branch, wt, "HEAD");
    const target = realpathSync(wt);
    const admin = realpathSync(git(target, "rev-parse", "--absolute-git-dir"));
    git(target, "push", "-q", "-u", "origin", branch);
    const bHead = git(target, "rev-parse", "HEAD");
    ageTree(target, admin);
    return { target, admin, head: bHead };
  };

  const baseFlags = (extra: string[] = []) => [
    "--repo-dir",
    repo,
    "--default-branch",
    "main",
    "--ownership",
    "none",
    "--min-idle-hours",
    "1",
    "--trusted-remote",
    "origin=" + remote,
    "--unknown-ignored-bytes",
    "1024",
    "--classify-command",
    "echo classify",
    "--export-command",
    "echo export",
    ...extra,
  ];

  const baseOverrides = (extra: Partial<RetireRuntimeOverrides> = {}): RetireRuntimeOverrides => ({
    processMount: idleProcessMount(),
    lockDir,
    journalDir,
    advisoryDir,
    ...extra,
  });

  return {
    root,
    remote,
    repo,
    common,
    head,
    lockDir,
    journalDir,
    advisoryDir,
    configDir,
    env,
    git,
    addDetached,
    addBranch,
    baseFlags,
    baseOverrides,
  };
}

function makeMergedForge(
  repository: string,
  pullsByBranch: Record<
    string,
    {
      head: string;
      state?: "open" | "merged" | "closed";
      labels?: string[];
      labelsComplete?: boolean;
      complete?: boolean;
      observedAt?: number;
      expiresAt?: number;
      upstream?: "present" | "deleted" | "unknown";
    }
  >,
  nowFn: () => number = Date.now,
): { forge: Forge; calls: string[] } {
  const calls: string[] = [];
  const forge: Forge = {
    repository,
    maxAgeMs: 60_000,
    now: nowFn,
    lookup(branch: string): Observation {
      calls.push(branch);
      const spec = pullsByBranch[branch];
      const t = nowFn();
      if (spec === undefined) {
        return {
          pulls: [],
          complete: true,
          observedAt: t,
          expiresAt: t + 60_000,
          upstream: "present",
        };
      }
      return {
        pulls: [
          {
            number: 42,
            repository,
            branch,
            state: spec.state ?? "merged",
            head: spec.head,
            labels: spec.labels ?? [],
            labelsComplete: spec.labelsComplete ?? true,
          },
        ],
        complete: spec.complete ?? true,
        observedAt: spec.observedAt ?? t,
        expiresAt: spec.expiresAt ?? t + 60_000,
        upstream: spec.upstream ?? "present",
      };
    },
  };
  return { forge, calls };
}

// =========================================================================
// 1. WL-clean-idle (positive full CLI retire!)
// =========================================================================
void test("WL-clean-idle positive full CLI retire removes clean aged checkout and preserves branch and peers", (t) => {
  const fx = makeFixture(t);
  const peer = fx.addDetached("wt-peer");
  const { target, admin } = fx.addDetached("wt-clean");

  // Give the index stale stat data (touch file mtime backward while keeping aged).
  const readme = join(target, "README.md");
  const older = new Date(Date.now() - 72 * 3600 * 1000);
  utimesSync(readme, older, older);

  const cliEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    XDG_STATE_HOME: join(fx.root, "state"),
    XDG_CONFIG_HOME: join(fx.root, "config"),
  };
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      new URL("../test/idle-process.ts", import.meta.url).href,
      cliPath,
      "worktree",
      "retire",
      ...fx.baseFlags(["--path", target, "--json"]),
    ],
    { cwd: fx.repo, env: cliEnv, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    data: { verdict: string; reason: string; next: string; path: string }[];
    error: unknown;
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.error, null);
  assert.equal(envelope.data.length, 1);
  const row = first(envelope.data);
  assert.equal(row.verdict, "retired", JSON.stringify(envelope.data));
  assert.equal(row.reason, "retired");
  assert.match(row.next, /worktree list --porcelain/u);

  // Target and admin are gone; peer and main branch remain intact.
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(admin), false);
  assert.equal(existsSync(peer.target), true);
  assert.equal(fx.git(fx.repo, "rev-parse", "--verify", "refs/heads/main"), fx.head);
});

// =========================================================================
// 2. WL-shared-stash (leaves refs/stash untouched and out of diagnostics)
// =========================================================================
void test("WL-shared-stash retires checkout leaving refs/stash intact and omitted from output", async (t) => {
  const fx = makeFixture(t);
  const { target } = fx.addDetached("wt-clean-s");
  writeFileSync(join(target, "README.md"), "stashed edit\n");
  fx.git(
    target,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "stash",
    "push",
    "-q",
    "-m",
    "shared-secret-stash",
  );
  const stashOid = fx.git(fx.repo, "rev-parse", "refs/stash");
  ageTree(target, realpathSync(fx.git(target, "rev-parse", "--absolute-git-dir")));

  const res = await retire(fx.baseFlags(["--path", target]), true, fx.env, fx.baseOverrides());
  assert.equal(res.rows.length, 1);
  const row = first(res.rows);
  assert.equal(row.verdict, "retired");
  assert.equal(row.reason, "retired");
  assert.equal(existsSync(target), false);
  assert.equal(fx.git(fx.repo, "rev-parse", "refs/stash"), stashOid);
  const serialized = JSON.stringify(res);
  assert.doesNotMatch(serialized, /stash/iu);
});

// =========================================================================
// 3. WL-live-retirement (explicit --path and landing --branch B --mode auto; never reads advisory)
// =========================================================================
void test("WL-live-retirement derives verdicts from live state for explicit --path and --branch B --mode auto", async (t) => {
  const fx = makeFixture(t);
  const dirty = fx.addDetached("wt-dirty-cached-eligible");
  writeFileSync(join(dirty.target, "README.md"), "live-edit\n");
  const clean = fx.addBranch("wt-landing", "feat/landed");

  // Write a misleading advisory cache claiming `dirty` is eligible and `clean` is not.
  const cacheFile = advisoryCachePath(fx.advisoryDir, utf8PathBytes(fx.common));
  writeFileSync(
    cacheFile,
    JSON.stringify({
      schema: 1,
      repo: "0".repeat(64),
      at: Math.floor(Date.now() / 1000),
      observed_at: new Date().toISOString(),
      ttl_seconds: 900,
      min_idle_hours: 1,
      count: 1,
      eligible: ["0000000000000000"],
    }),
    { mode: 0o600 },
  );

  // Explicit --path on live-dirty checkout -> Keep (tracked-edits) despite cache!
  const dirtyRes = await retire(
    fx.baseFlags(["--path", dirty.target]),
    true,
    fx.env,
    fx.baseOverrides(),
  );
  const dirtyRow = first(dirtyRes.rows);
  assert.equal(dirtyRow.verdict, "keep");
  assert.equal(dirtyRow.reason, "tracked-edits");
  assert.equal(existsSync(dirty.target), true);

  // Landing --branch feat/landed --mode auto with global switch enabled in user config -> Retired!
  const userCfg = join(fx.configDir, "worktree.json");
  writeFileSync(userCfg, JSON.stringify({ retire: "auto", autoRetireEnabled: true }) + "\n", {
    mode: 0o600,
  });
  const { forge } = makeMergedForge("owner/repo", { "feat/landed": { head: clean.head } });
  const landingRes = await retire(
    fx.baseFlags(["--branch", "feat/landed", "--mode", "auto", "--user-config", userCfg]),
    true,
    fx.env,
    fx.baseOverrides({ forge }),
  );
  assert.equal(landingRes.rows.length, 1);
  const landingRow = first(landingRes.rows);
  assert.equal(landingRow.verdict, "retired", JSON.stringify(landingRes.rows));
  assert.equal(landingRow.reason, "retired");
  assert.equal(existsSync(clean.target), false);
  // Local branch ref preserved after landing retirement.
  assert.equal(fx.git(fx.repo, "rev-parse", "--verify", "refs/heads/feat/landed"), clean.head);
});

// =========================================================================
// 4. WL-revalidation-race (state/HEAD/file changed during release or between Steps 5 and 6 -> kept!)
// =========================================================================
void test("WL-revalidation-race keeps checkout when file, lock, or HEAD changes between Steps 4, 5, and 6", async (t) => {
  // Variant A: tracked edit injected right after Step 4 release, before Step 5 revalidation.
  {
    const fx = makeFixture(t);
    const { target } = fx.addDetached("wt-race-step5");
    const res = await retire(
      fx.baseFlags(["--path", target]),
      true,
      fx.env,
      fx.baseOverrides({
        onAfterRelease: () => {
          writeFileSync(join(target, "README.md"), "race-during-release\n");
        },
      }),
    );
    assert.equal(res.rows.length, 1);
    const row = first(res.rows);
    assert.equal(row.verdict, "keep");
    assert.equal(row.reason, "tracked-edits");
    assert.equal(existsSync(target), true);
  }

  // Variant B: worktree locked right after Step 4 release, before Step 5 revalidation.
  {
    const fx = makeFixture(t);
    const { target } = fx.addDetached("wt-race-lock");
    const res = await retire(
      fx.baseFlags(["--path", target]),
      true,
      fx.env,
      fx.baseOverrides({
        onAfterRelease: () => {
          fx.git(fx.repo, "worktree", "lock", target);
        },
      }),
    );
    assert.equal(res.rows.length, 1);
    const row = first(res.rows);
    assert.equal(row.verdict, "keep");
    assert.equal(row.reason, "worktree-lock");
    assert.equal(existsSync(target), true);
  }

  // Variant C: tracked file edited between Step 5 and Step 6 (caught by Step 6.2 nsec check!).
  {
    const fx = makeFixture(t);
    const { target } = fx.addDetached("wt-race-step6");
    const res = await retire(
      fx.baseFlags(["--path", target]),
      true,
      fx.env,
      fx.baseOverrides({
        onBeforeSeal: () => {
          writeFileSync(join(target, "README.md"), "race-before-seal\n");
        },
      }),
    );
    assert.equal(res.rows.length, 1);
    const row = first(res.rows);
    assert.equal(row.verdict, "keep");
    assert.equal(row.reason, "tracked-edits");
    assert.equal(existsSync(target), true);
  }
});

// =========================================================================
// 5. WL-concurrent-retirement (live holder -> admission-timeout -> R; completed -> already-retired)
// =========================================================================
void test("WL-concurrent-retirement returns admission-timeout -> R when contender holds lock, and already-retired after release", async (t) => {
  const fx = makeFixture(t);
  const { target, admin } = fx.addDetached("wt-contended");
  const admission = createLinuxAdmissionProvider({ lockDir: fx.lockDir });
  const keys = [pathAdmissionKey(fx.common, target), adminAdmissionKey(fx.common, admin)];
  const hold = await admission.acquire(keys, "exclusive", performance.now() + 2000);
  assert.ok(hold);
  t.after(() => admission.release(hold));

  // Contender holds lock past admitBudgetMs -> admission-timeout -> R + fuser diagnostic, untouched!
  const timedOut = await retire(
    fx.baseFlags(["--path", target]),
    true,
    fx.env,
    fx.baseOverrides({ admitBudgetMs: 80 }),
  );
  assert.equal(timedOut.rows.length, 1);
  const timedOutRow = first(timedOut.rows);
  assert.equal(timedOutRow.verdict, "keep");
  assert.equal(timedOutRow.reason, "admission-timeout");
  assert.match(timedOutRow.next, /swarmready worktree retire .* --path /u);
  assert.match(timedOutRow.diagnostic ?? "", /^fuser -v /u);
  assert.equal(existsSync(target), true);

  // Release lock, retire once -> retired, then second invocation on same path -> already-retired or registration-missing!
  await admission.release(hold);
  const firstRes = await retire(fx.baseFlags(["--path", target]), true, fx.env, fx.baseOverrides());
  assert.equal(first(firstRes.rows).verdict, "retired");
  assert.equal(existsSync(target), false);
  const second = await retire(fx.baseFlags(["--path", target]), true, fx.env, fx.baseOverrides());
  const secondRow = first(second.rows);
  assert.equal(secondRow.verdict, "keep");
  assert.equal(secondRow.reason, "registration-missing");
});

// =========================================================================
// 6. WL-git-removal-failed (unforced removal failure -> remove-failed exit 1, B13 Branch 1 & 3, F19 batchHalted)
// =========================================================================
void test("WL-git-removal-failed classifies Branch 1, Branch 3 orphan -> recovery-required, and halts batch on F19", async (t) => {
  // Branch 1: dirty file injected right before Step 7 spawn -> unforced git remove fails (exit 128), checkout intact.
  {
    const fx = makeFixture(t);
    const { target } = fx.addDetached("wt-fail-b1");
    const res = await retire(
      fx.baseFlags(["--path", target]),
      true,
      fx.env,
      fx.baseOverrides({
        onBeforeRemove: () => {
          writeFileSync(join(target, "untracked-last-second.txt"), "keep\n");
        },
      }),
    );
    assert.equal(res.rows.length, 1);
    const row = first(res.rows);
    assert.equal(row.verdict, "keep");
    assert.equal(row.reason, "remove-failed");
    assert.equal(reasonExit(row.reason, row.mutated), 1);
    assert.ok(
      rowsError(
        res.rows.map((r) =>
          r.mutated === undefined
            ? { reason: r.reason, next: r.next }
            : { reason: r.reason, next: r.next, mutated: r.mutated },
        ),
      ) !== null,
    );
    assert.match(row.next, /swarmready worktree retire /u);
    assert.equal(existsSync(target), true);
  }

  // F19 surviving mutator -> batchHalted: second sibling is immediately halted (batch-halted -> R) and locks released!
  {
    const fx = makeFixture(t);
    const first = fx.addDetached("wt-f19-a");
    const second = fx.addDetached("wt-f19-b");
    const res = await retire(
      fx.baseFlags(["--apply", "--path", first.target, "--path", second.target]),
      true,
      fx.env,
      fx.baseOverrides({
        groupAlive: () => true,
        graceMs: 10,
      }),
    );
    assert.equal(res.rows.length, 2);
    const byPath = new Map(res.rows.map((r) => [r.path, r]));
    const firstRow = byPath.get(first.target);
    const secondRow = byPath.get(second.target);
    assert.ok(firstRow !== undefined);
    assert.ok(secondRow !== undefined);
    assert.equal(firstRow.reason, "remove-failed");
    assert.equal(reasonExit(firstRow.reason, firstRow.mutated), 1);
    assert.equal(secondRow.reason, "batch-halted");
    assert.match(secondRow.next, /swarmready worktree retire /u);
    // Untouched sibling still exists and its admission locks are free!
    assert.equal(existsSync(second.target), true);
    const secondLockState = await probeAdmissionHeld(
      [pathAdmissionKey(fx.common, second.target), adminAdmissionKey(fx.common, second.admin)],
      { lockDir: fx.lockDir },
    );
    assert.equal(secondLockState, "free");
  }

  // Branch 3 (B12 partial-removal orphan): target remains after registration/admin deleted ->
  // run 1 gives remove-failed -> H (exit 1); run 2 (explicit & unfiltered preview) gives recovery-required -> H (exit 1)!
  {
    const fx = makeFixture(t);
    const { target } = fx.addDetached("wt-orphan-b3");
    const res1 = await retire(
      fx.baseFlags(["--path", target]),
      true,
      fx.env,
      fx.baseOverrides({
        lstatPath: (p) =>
          p === target
            ? { status: "present", kind: "dir", dev: "1", ino: "2", birthtimeNs: "3" }
            : { status: "missing" },
      }),
    );
    const row1 = first(res1.rows);
    assert.equal(row1.reason, "remove-failed");
    assert.equal(reasonExit(row1.reason, row1.mutated), 1);
    // Recreate an orphan dir at target (simulating partial deletion where git dropped registration & admin).
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "leftover.txt"), "orphan\n");

    const res2Explicit = await retire(
      fx.baseFlags(["--path", target]),
      true,
      fx.env,
      fx.baseOverrides(),
    );
    const row2Explicit = first(res2Explicit.rows);
    assert.equal(row2Explicit.reason, "recovery-required");
    assert.equal(reasonExit(row2Explicit.reason), 1);

    const res2Preview = await retire(fx.baseFlags(), true, fx.env, fx.baseOverrides());
    assert.ok(
      res2Preview.rows.some((r) => r.reason === "recovery-required" && r.path === target),
      "unfiltered preview must surface B12 orphan as recovery-required",
    );
  }
});

// =========================================================================
// 7. WL-user-retirement-disabled (retire: "off" wins even on explicit --path!)
// =========================================================================
void test("WL-user-retirement-disabled keeps even explicit --path when user config sets retire: off", async (t) => {
  const fx = makeFixture(t);
  const { target } = fx.addDetached("wt-user-off");
  const userCfg = join(fx.configDir, "worktree.json");
  writeFileSync(userCfg, JSON.stringify({ retire: "off" }) + "\n", { mode: 0o600 });

  let gitCalls = 0;
  const res = await retire(
    fx.baseFlags(["--path", target, "--user-config", userCfg]),
    true,
    fx.env,
    fx.baseOverrides({
      preferenceCommand: "cat " + userCfg,
      runner: () => {
        gitCalls++;
        throw new Error("must not run Git discovery when user config sets retire: off");
      },
    }),
  );
  assert.equal(res.rows.length, 1);
  const resRow = first(res.rows);
  assert.equal(resRow.verdict, "keep");
  assert.equal(resRow.reason, "user-retirement-disabled");
  assert.equal(resRow.next, "cat " + userCfg);
  assert.equal(gitCalls, 0, "Step 1.3 retire: off must stop before Git discovery");
  assert.equal(existsSync(target), true);

  // Mid-run flip to retire: "off" between Step 5 and Step 6 (caught by Step 6.1) keeps checkout!
  writeFileSync(userCfg, JSON.stringify({ retire: "advise" }) + "\n", { mode: 0o600 });
  const midFlip = await retire(
    fx.baseFlags(["--path", target, "--user-config", userCfg]),
    true,
    fx.env,
    fx.baseOverrides({
      preferenceCommand: "cat " + userCfg,
      onBeforeSeal: () => {
        writeFileSync(userCfg, JSON.stringify({ retire: "off" }) + "\n", { mode: 0o600 });
      },
    }),
  );
  const midRow = first(midFlip.rows);
  assert.equal(midRow.verdict, "keep");
  assert.equal(midRow.reason, "user-retirement-disabled");
  assert.equal(existsSync(target), true);

  // Malformed user config -> unknown-retirement-preference -> P.
  writeFileSync(userCfg, "{not-json", { mode: 0o600 });
  const bad = await retire(
    fx.baseFlags(["--path", target, "--user-config", userCfg]),
    true,
    fx.env,
    fx.baseOverrides({ preferenceCommand: "cat " + userCfg }),
  );
  const badRow = first(bad.rows);
  assert.equal(badRow.reason, "unknown-retirement-preference");
  assert.equal(badRow.next, "cat " + userCfg);
  assert.equal(existsSync(target), true);
});

// =========================================================================
// 8. WL-automatic-retirement-opt-out (opt-out label, missing/stale labels, disabled global switch)
// =========================================================================
void test("WL-automatic-retirement-opt-out blocks --branch and --mode auto on global switch, opt-out label, and incomplete labels", async (t) => {
  const fx = makeFixture(t);
  const { target, head } = fx.addBranch("wt-auto-opt", "feat/opt-out");

  // 1. Disabled global switch -> automatic-retirement-opt-out -> R with ZERO forge calls!
  {
    const { forge, calls } = makeMergedForge("owner/repo", { "feat/opt-out": { head } });
    const res = await retire(
      fx.baseFlags(["--branch", "feat/opt-out", "--mode", "advise"]),
      true,
      fx.env,
      fx.baseOverrides({ forge, autoRetireEnabled: false }),
    );
    // --branch forces isAutomatic=true even when --mode advise is passed (non-downgradeable!).
    assert.equal(res.rows.length, 1);
    const row = first(res.rows);
    assert.equal(row.verdict, "keep");
    assert.equal(row.reason, "automatic-retirement-opt-out");
    assert.match(row.next, /swarmready worktree retire .* --path /u);
    assert.equal(calls.length, 0, "disabled global switch must make ZERO forge calls");
    assert.equal(existsSync(target), true);
  }

  // 2. Per-PR opt-out label -> automatic-retirement-opt-out -> R.
  {
    const { forge } = makeMergedForge("owner/repo", {
      "feat/opt-out": { head, labels: ["keep-worktree"] },
    });
    const res = await retire(
      fx.baseFlags(["--branch", "feat/opt-out", "--mode", "auto"]),
      true,
      fx.env,
      fx.baseOverrides({ forge, autoRetireEnabled: true, optOutLabels: ["keep-worktree"] }),
    );
    assert.equal(first(res.rows).reason, "automatic-retirement-opt-out");
    assert.equal(existsSync(target), true);
  }

  // 3. Incomplete labels -> automatic-retirement-opt-out -> R (never masked by unknown-pr!).
  {
    const { forge } = makeMergedForge("owner/repo", {
      "feat/opt-out": { head, labels: [], labelsComplete: false },
    });
    const res = await retire(
      fx.baseFlags(["--mode", "auto"]),
      true,
      fx.env,
      fx.baseOverrides({ forge, autoRetireEnabled: true }),
    );
    const branchRow = res.rows.find((r) => r.path === target);
    assert.equal(branchRow?.reason, "automatic-retirement-opt-out");
    assert.equal(existsSync(target), true);
  }

  // 4. Explicit R (--path without --mode auto / --branch) still retires cleanly!
  {
    const { forge } = makeMergedForge("owner/repo", {
      "feat/opt-out": { head, labels: ["keep-worktree"] },
    });
    const res = await retire(
      fx.baseFlags(["--path", target]),
      true,
      fx.env,
      fx.baseOverrides({ forge, autoRetireEnabled: false, optOutLabels: ["keep-worktree"] }),
    );
    assert.equal(first(res.rows).verdict, "retired");
    assert.equal(existsSync(target), false);
  }
});

// =========================================================================
// 9. WL-checkouts-on-pr-branch (multiple registrations on same branch)
// =========================================================================
void test("WL-checkouts-on-pr-branch evaluates all matching checkouts and retires only eligible ones", async (t) => {
  const fx = makeFixture(t);
  const first = fx.addBranch("wt-pr-1", "feat/shared-pr");
  // Create a second registration checked out on the same branch using --force worktree add.
  const wt2 = join(fx.root, "wt-pr-2");
  fx.git(fx.repo, "worktree", "add", "-q", "--force", wt2, "feat/shared-pr");
  const secondTarget = realpathSync(wt2);
  const secondAdmin = realpathSync(fx.git(secondTarget, "rev-parse", "--absolute-git-dir"));
  ageTree(secondTarget, secondAdmin);
  // Make the second checkout dirty so it has an independent Keep reason.
  writeFileSync(join(secondTarget, "README.md"), "dirty-sibling\n");

  const userCfg = join(fx.configDir, "worktree.json");
  writeFileSync(userCfg, JSON.stringify({ retire: "auto", autoRetireEnabled: true }) + "\n", {
    mode: 0o600,
  });
  const { forge } = makeMergedForge("owner/repo", { "feat/shared-pr": { head: first.head } });
  const res = await retire(
    fx.baseFlags(["--branch", "feat/shared-pr", "--mode", "auto", "--user-config", userCfg]),
    true,
    fx.env,
    fx.baseOverrides({ forge }),
  );
  assert.equal(res.rows.length, 2);
  const byPath = new Map(res.rows.map((r) => [r.path, r]));
  assert.equal(byPath.get(first.target)?.verdict, "retired", JSON.stringify(res.rows));
  assert.equal(byPath.get(secondTarget)?.verdict, "keep");
  assert.equal(byPath.get(secondTarget)?.reason, "tracked-edits");
  assert.equal(existsSync(first.target), false);
  assert.equal(existsSync(secondTarget), true);
});

// =========================================================================
// 10. WL-bulk-preview (zero mutations, scoped --apply --path ..., advisory only on complete unfiltered)
// =========================================================================
void test("WL-bulk-preview makes zero mutations, prints scoped --apply, and writes advisory only on unfiltered runs", async (t) => {
  const fx = makeFixture(t);
  const wt1 = fx.addDetached("wt-bulk-1");
  const wt2 = fx.addDetached("wt-bulk-2");
  const idx1Before = lstatSync(join(wt1.admin, "index")).mtimeMs;
  const idx2Before = lstatSync(join(wt2.admin, "index")).mtimeMs;

  // Step 1: Unfiltered preview -> zero mutations, both marked retire/eligible, scoped --apply command!
  const preview = await retire(fx.baseFlags(), true, fx.env, fx.baseOverrides());
  assert.equal(existsSync(wt1.target), true);
  assert.equal(existsSync(wt2.target), true);
  assert.equal(lstatSync(join(wt1.admin, "index")).mtimeMs, idx1Before);
  assert.equal(lstatSync(join(wt2.admin, "index")).mtimeMs, idx2Before);

  const row1 = preview.rows.find((r) => r.path === wt1.target);
  const row2 = preview.rows.find((r) => r.path === wt2.target);
  assert.ok(row1 !== undefined);
  assert.ok(row2 !== undefined);
  assert.equal(row1.verdict, "retire");
  assert.equal(row1.reason, "eligible");
  assert.equal(row2.verdict, "retire");
  assert.equal(row2.reason, "eligible");
  assert.match(row1.next, /--apply/u);
  assert.ok(row1.next.includes(wt1.target));
  assert.ok(row1.next.includes(wt2.target));

  // Complete unfiltered preview MUST publish advisory cache v1 with both detached paths.
  const cached = readAdvisoryCache({
    commonBytes: utf8PathBytes(fx.common),
    expectedMinIdleHours: 1,
    stateDir: fx.advisoryDir,
  });
  assert.ok(cached !== undefined);
  assert.equal(cached.schema, 1);
  assert.equal(cached.count, 2);

  // Step 2: Add a 3rd eligible checkout and lock wt2 after preview!
  const wt3 = fx.addDetached("wt-bulk-3");
  fx.git(fx.repo, "worktree", "lock", wt2.target);

  // Run scoped --apply --path wt1 --path wt2: retires wt1, keeps wt2 (worktree-lock), leaves wt3 untouched!
  const applied = await retire(
    fx.baseFlags(["--apply", "--path", wt1.target, "--path", wt2.target]),
    true,
    fx.env,
    fx.baseOverrides(),
  );
  assert.equal(applied.rows.length, 2);
  const appByPath = new Map(applied.rows.map((r) => [r.path, r]));
  assert.equal(appByPath.get(wt1.target)?.verdict, "retired");
  assert.equal(appByPath.get(wt2.target)?.verdict, "keep");
  assert.equal(appByPath.get(wt2.target)?.reason, "worktree-lock");
  assert.equal(existsSync(wt1.target), false);
  assert.equal(existsSync(wt2.target), true);
  assert.equal(existsSync(wt3.target), true);

  // Filtered --apply MUST NOT overwrite the advisory cache (count still 2 from unfiltered preview!).
  const cachedAfterApply = readAdvisoryCache({
    commonBytes: utf8PathBytes(fx.common),
    expectedMinIdleHours: 1,
    stateDir: fx.advisoryDir,
  });
  assert.equal(cachedAfterApply?.count, 2);
});

// =========================================================================
// 11. WL-invalid-advisory-cache (retire never reads advisory cache, even FIFO / bad mode)
// =========================================================================
void test("WL-invalid-advisory-cache retire never reads FIFO or non-0600 advisory cache and replaces atomically on unfiltered run", async (t) => {
  const fx = makeFixture(t);
  const { target } = fx.addDetached("wt-adv-fifo");
  const cachePath = advisoryCachePath(fx.advisoryDir, utf8PathBytes(fx.common));
  execFileSync("mkfifo", ["-m", "0644", cachePath]);

  // Explicit --path retire must NOT open/hang on FIFO and must NOT overwrite it.
  const explicitRes = await retire(
    fx.baseFlags(["--path", target]),
    true,
    fx.env,
    fx.baseOverrides(),
  );
  assert.equal(first(explicitRes.rows).verdict, "retired");
  assert.equal(lstatSync(cachePath).isFIFO(), true);

  // Complete unfiltered run atomically replaces FIFO with a valid 0600 schema v1 cache!
  const previewRes = await retire(fx.baseFlags(), true, fx.env, fx.baseOverrides());
  assert.ok(previewRes.rows.length >= 1);
  assert.equal(lstatSync(cachePath).isFile(), true);
  assert.equal(lstatSync(cachePath).mode & 0o7777, 0o600);
  const fresh = readAdvisoryCache({
    commonBytes: utf8PathBytes(fx.common),
    expectedMinIdleHours: 1,
    stateDir: fx.advisoryDir,
  });
  assert.ok(fresh !== undefined);
  assert.equal(fresh.count, 0);
});

// =========================================================================
// 12. WL-gate-agreement (parameterized: inventory Keep reason/next === retire Keep reason/next)
// =========================================================================
void test("WL-gate-agreement inventory and retire produce identical Keep reason and next with zero removals", async (t) => {
  const cases: {
    name: string;
    expectedReason: string;
    setup: (fx: RepoFixture) => string;
  }[] = [
    {
      name: "primary-checkout",
      expectedReason: "primary-checkout",
      setup: (fx) => fx.repo,
    },
    {
      name: "worktree-lock",
      expectedReason: "worktree-lock",
      setup: (fx) => {
        const wt = fx.addDetached("wt-ga-lock");
        fx.git(fx.repo, "worktree", "lock", wt.target);
        return wt.target;
      },
    },
    {
      name: "tracked-edits",
      expectedReason: "tracked-edits",
      setup: (fx) => {
        const wt = fx.addDetached("wt-ga-tracked");
        writeFileSync(join(wt.target, "README.md"), "modified\n");
        return wt.target;
      },
    },
    {
      name: "untracked-files",
      expectedReason: "untracked-files",
      setup: (fx) => {
        const wt = fx.addDetached("wt-ga-untracked");
        writeFileSync(join(wt.target, "new.txt"), "untracked\n");
        return wt.target;
      },
    },
    {
      name: "git-operation",
      expectedReason: "git-operation",
      setup: (fx) => {
        const wt = fx.addDetached("wt-ga-op");
        writeFileSync(join(wt.admin, "MERGE_HEAD"), fx.head + "\n");
        return wt.target;
      },
    },
    {
      name: "recent-activity",
      expectedReason: "recent-activity",
      setup: (fx) => {
        const wt = fx.addDetached("wt-ga-recent");
        const now = new Date();
        utimesSync(join(wt.target, "README.md"), now, now);
        return wt.target;
      },
    },
    {
      name: "nested-repository",
      expectedReason: "nested-repository",
      setup: (fx) => {
        const wt = fx.addDetached("wt-ga-nested");
        const nested = join(wt.target, "subrepo");
        fx.git(wt.target, "init", "-q", nested);
        writeFileSync(join(fx.common, "info", "exclude"), "subrepo/\n");
        ageTree(wt.target, wt.admin);
        return wt.target;
      },
    },
  ];

  for (const c of cases) {
    const fx = makeFixture(t);
    const target = c.setup(fx);
    const invRows = await inventory({
      repo: fx.repo,
      cwd: fx.repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      minIdleHours: 1,
      lookupTimeoutMs: 15000,
      trustedRemotes: new Map([["origin", fx.remote]]),
      ignored: {
        unknownBytes: 1024,
        classifyCommand: "echo classify",
        exportCommand: "echo export",
      },
      processMount: idleProcessMount(),
      journalDir: fx.journalDir,
      lockDir: fx.lockDir,
    });
    const invRow = invRows.find((r) => r.path === target);
    assert.ok(invRow !== undefined, c.name + " must exist in inventory");
    assert.equal(invRow.reason, c.expectedReason, c.name);

    const retRes = await retire(fx.baseFlags(["--path", target]), true, fx.env, fx.baseOverrides());
    assert.equal(retRes.rows.length, 1, c.name);
    const retRow = first(retRes.rows, c.name);
    assert.equal(retRow.verdict, "keep", c.name);
    assert.equal(retRow.reason, invRow.reason, c.name + " reason must agree");
    assert.equal(retRow.next, invRow.next, c.name + " next must agree");
    assert.equal(existsSync(target), true, c.name + " checkout must survive");
  }
});

// =========================================================================
// 13. WL-evidence-discard sidebar rejection on --mode auto / --branch / --apply
// =========================================================================
void test("WL-evidence-discard rejects confirmation on --mode auto, --branch, and --apply with discard-rejected -> E", async (t) => {
  const fx = makeFixture(t);
  const { target } = fx.addDetached("wt-discard-guard");
  const digest = "a".repeat(64);
  for (const extra of [
    ["--mode", "auto", "--path", target, "--discard-evidence", "out.log=" + digest],
    ["--branch", "feat", "--discard-evidence", "out.log=" + digest],
    ["--apply", "--path", target, "--discard-evidence", "out.log=" + digest],
  ]) {
    const res = await retire(fx.baseFlags(extra), true, fx.env, fx.baseOverrides());
    assert.equal(res.rows.length, 1, extra.join(" "));
    const row = first(res.rows, extra.join(" "));
    assert.equal(row.verdict, "keep", extra.join(" "));
    assert.equal(row.reason, "discard-rejected", extra.join(" "));
    assert.equal(row.next, "echo export", extra.join(" "));
    assert.equal(existsSync(target), true, extra.join(" "));
  }
});

// =========================================================================
// 14. WL-validation-children (retires two children Steps 4-7 before parent; dirty child blocks all 3)
// =========================================================================
void test("WL-validation-children retires two verified children before parent and keeps group when a child is dirty", async (t) => {
  // Positive case: two clean children under ignored dirs in parent -> both retired first, then parent!
  {
    const fx = makeFixture(t);
    writeFileSync(join(fx.common, "info", "exclude"), "val-child-1/\nval-child-2/\n");
    const parent = fx.addDetached("wt-val-parent");
    const child1Path = join(parent.target, "val-child-1");
    const child2Path = join(parent.target, "val-child-2");
    fx.git(fx.repo, "worktree", "add", "-q", "--detach", child1Path, "HEAD");
    fx.git(fx.repo, "worktree", "add", "-q", "--detach", child2Path, "HEAD");
    const child1Target = realpathSync(child1Path);
    const child2Target = realpathSync(child2Path);
    ageTree(child1Target, realpathSync(fx.git(child1Target, "rev-parse", "--absolute-git-dir")));
    ageTree(child2Target, realpathSync(fx.git(child2Target, "rev-parse", "--absolute-git-dir")));
    ageTree(parent.target, parent.admin);

    const flags = fx
      .baseFlags(["--path", parent.target])
      .map((v, i, arr) => (arr[i - 1] === "--min-idle-hours" ? "0" : v));
    const res = await retire(
      flags,
      true,
      fx.env,
      fx.baseOverrides({
        validationChildren: new Map([[parent.target, [child1Target, child2Target]]]),
      }),
    );
    assert.deepEqual(
      res.rows.map((r) => [r.path, r.verdict]),
      [
        [child1Target, "retired"],
        [child2Target, "retired"],
        [parent.target, "retired"],
      ],
      JSON.stringify(res.rows),
    );
    assert.equal(existsSync(child1Target), false);
    assert.equal(existsSync(child2Target), false);
    assert.equal(existsSync(parent.target), false);
  }

  // Negative case: dirty validation child keeps ALL THREE with zero removals!
  {
    const fx = makeFixture(t);
    writeFileSync(join(fx.common, "info", "exclude"), "val-child-1/\nval-child-2/\n");
    const parent = fx.addDetached("wt-val-parent-dirty");
    const child1Path = join(parent.target, "val-child-1");
    const child2Path = join(parent.target, "val-child-2");
    fx.git(fx.repo, "worktree", "add", "-q", "--detach", child1Path, "HEAD");
    fx.git(fx.repo, "worktree", "add", "-q", "--detach", child2Path, "HEAD");
    const child1Target = realpathSync(child1Path);
    const child2Target = realpathSync(child2Path);
    ageTree(child1Target, realpathSync(fx.git(child1Target, "rev-parse", "--absolute-git-dir")));
    ageTree(child2Target, realpathSync(fx.git(child2Target, "rev-parse", "--absolute-git-dir")));
    ageTree(parent.target, parent.admin);
    writeFileSync(join(child2Target, "README.md"), "dirty-child\n");

    const flags = fx
      .baseFlags(["--path", parent.target])
      .map((v, i, arr) => (arr[i - 1] === "--min-idle-hours" ? "0" : v));
    const res = await retire(
      flags,
      true,
      fx.env,
      fx.baseOverrides({
        validationChildren: new Map([[parent.target, [child1Target, child2Target]]]),
      }),
    );
    assert.equal(res.rows.length, 1);
    const row = first(res.rows);
    assert.equal(row.verdict, "keep");
    assert.equal(row.reason, "tracked-edits");
    assert.equal(existsSync(child1Target), true);
    assert.equal(existsSync(child2Target), true);
    assert.equal(existsSync(parent.target), true);
  }
});

void test("WL-invalid-advisory-cache unwritable advisory dir emits advisory-unavailable warning without changing exit 0", async (t) => {
  const fx = makeFixture(t);
  fx.addDetached("wt-adv-warn");
  chmodSync(fx.advisoryDir, 0o500);
  try {
    const res = await retire(fx.baseFlags(), true, fx.env, fx.baseOverrides());
    assert.equal(rowsError(res.rows.map((r) => ({ reason: r.reason, next: r.next }))), null);
    assert.equal(res.warnings.length, 1);
    assert.equal(first(res.warnings).code, "advisory-unavailable");
    assert.equal(readFileSync(join(fx.repo, "README.md"), "utf8"), "hello\n");
  } finally {
    chmodSync(fx.advisoryDir, 0o700);
  }
});
