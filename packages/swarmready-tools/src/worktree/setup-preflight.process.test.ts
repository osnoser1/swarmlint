import assert from "node:assert/strict";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { execFileSync } from "../test/worktree-process.ts";
import { loadSetupConfig, parseSetupConfig, type ProjectWorktreeConfig } from "./setup-config.ts";
import { preflightSetup } from "./setup-preflight.ts";

function makeTempDir(t: { after: (fn: () => void) => void }, prefix: string): string {
  const base =
    process.env.XDG_STATE_HOME !== undefined &&
    process.env.XDG_STATE_HOME !== "" &&
    !process.env.XDG_STATE_HOME.startsWith("/tmp")
      ? process.env.XDG_STATE_HOME
      : join(homedir(), ".local", "state");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(base, prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeConfig(overrides: Partial<Record<string, unknown>> = {}): ProjectWorktreeConfig {
  const raw = {
    version: 1,
    projectId: "preflight-test",
    exclude: [".worktree/records"],
    steps: [
      {
        kind: "copy",
        id: "copy-env",
        from: "primary",
        paths: [".env.local", "config/app.env"],
        existing: "preserve",
        missing: "fail",
      },
      {
        kind: "merge",
        id: "merge-state",
        from: "primary",
        sourceDir: ".worktree",
        targetDir: ".worktree",
        missing: "skip",
        fileMode: 0o600,
        dirMode: 0o700,
        symlinks: "preserve",
        exclude: [".worktree/records"],
      },
    ],
    commands: {
      setup: "swarmready worktree setup --config /etc/wt.json",
      allocateRetry: "swarmready worktree resource --config /etc/wt.json",
      inspectResource: "swarmready worktree resource --inspect --config /etc/wt.json",
      applyProfileAfterStop: "swarmready worktree resource --apply --config /etc/wt.json",
      releaseRetry: "swarmready worktree retire --config /etc/wt.json",
    },
    ...overrides,
  };
  const parsed = parseSetupConfig(raw);
  assert.equal(parsed.ok, true);
  return parsed.config;
}

function snapshotTree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    const entries = readdirSync(dir).sort();
    for (const entry of entries) {
      const full = join(dir, entry);
      const r = rel === "" ? entry : rel + "/" + entry;
      const st = lstatSync(full, { bigint: true });
      if (st.isSymbolicLink()) {
        out.push(`L ${r} -> ${readlinkSync(full)}`);
      } else if (st.isDirectory()) {
        out.push(`D ${r}`);
        walk(full, r);
      } else if (st.isFile()) {
        out.push(`F ${r} ${st.size} ${st.mtimeNs} ${readFileSync(full, "hex")}`);
      } else {
        out.push(`O ${r} ${st.mode}`);
      }
    }
  };
  walk(root, "");
  return out;
}

function git(args: string[], cwd?: string): void {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "fixture@localhost",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "fixture@localhost",
    },
  });
}

function createRepoWithWorktree(dir: string): { primary: string; target: string } {
  const primary = join(dir, "primary");
  const target = join(dir, "wt-1");
  git(["init", "-q", primary]);
  writeFileSync(join(primary, "README.md"), "hello\n");
  git(["add", "README.md"], primary);
  git(["commit", "-qm", "init"], primary);
  git(["worktree", "add", "-q", "-b", "wt-1", target], primary);
  mkdirSync(join(primary, "config"), { recursive: true });
  writeFileSync(join(primary, ".env.local"), "SECRET_ENV=primary-val\n");
  writeFileSync(join(primary, "config/app.env"), "APP=1\n");
  mkdirSync(join(primary, ".worktree/records"), { recursive: true });
  writeFileSync(join(primary, ".worktree/records/lease.json"), '{"owner":"primary"}\n');
  return { primary, target };
}

void test("WL-setup-source resolves explicit source and verified common-dir fallback without writes", async (t) => {
  const dir = makeTempDir(t, "preflight-src-");
  const { primary, target } = createRepoWithWorktree(dir);
  const config = makeConfig();

  const beforePrimary = snapshotTree(primary);
  const beforeTarget = snapshotTree(target);

  const explicit = await preflightSetup({ config, source: primary, target });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.sourceMode, "explicit");
  assert.equal(explicit.canonicalPrimary, primary);
  assert.equal(explicit.canonicalTarget, target);
  assert.deepEqual(explicit.prunedExcludes, [".worktree/records"]);
  assert.equal(explicit.requiredSources.length, 3);

  const fallback = await preflightSetup({ config, target });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.sourceMode, "common-dir");
  assert.equal(fallback.canonicalPrimary, primary);
  assert.equal(fallback.canonicalTarget, target);

  assert.deepEqual(snapshotTree(primary), beforePrimary);
  assert.deepEqual(snapshotTree(target), beforeTarget);
});

void test("WL-setup-source rejects bare common repo and --separate-git-dir before copying", async (t) => {
  const dir = makeTempDir(t, "preflight-bad-src-");
  const config = makeConfig({ steps: [] });

  // Bare repo + linked worktree
  const bare = join(dir, "bare.git");
  const bareWt = join(dir, "bare-wt");
  git(["init", "-q", "--bare", bare]);
  const emptyTree = execFileSync("git", [
    "--git-dir=" + bare,
    "hash-object",
    "-t",
    "tree",
    "/dev/null",
  ])
    .toString("utf8")
    .trim();
  const commit = execFileSync(
    "git",
    ["--git-dir=" + bare, "commit-tree", "-m", "init", emptyTree],
    {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "fixture@localhost",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "fixture@localhost",
      },
    },
  )
    .toString("utf8")
    .trim();
  git(["--git-dir=" + bare, "update-ref", "refs/heads/main", commit]);
  git(["--git-dir=" + bare, "worktree", "add", "-q", bareWt, "main"]);

  const beforeBareWt = snapshotTree(bareWt);
  const rBare = await preflightSetup({ config, target: bareWt });
  assert.equal(rBare.ok, false);
  assert.equal(rBare.reason, "setup-source-invalid");
  assert.match(rBare.detail, /is bare;/u);
  assert.match(rBare.next, /--source <primary-checkout>/u);
  assert.deepEqual(snapshotTree(bareWt), beforeBareWt);

  // Separate git dir outside primary tree
  const sepWork = join(dir, "sep-work");
  const sepGit = join(dir, "sep-git");
  const sepWt = join(dir, "sep-wt");
  git(["init", "-q", sepWork, "--separate-git-dir", sepGit]);
  writeFileSync(join(sepWork, "a.txt"), "1\n");
  git(["add", "a.txt"], sepWork);
  git(["commit", "-qm", "init"], sepWork);
  git(["worktree", "add", "-q", "-b", "wt", sepWt], sepWork);

  const beforeSepWt = snapshotTree(sepWt);
  const rSep = await preflightSetup({ config, target: sepWt });
  assert.equal(rSep.ok, false);
  assert.equal(rSep.reason, "setup-source-invalid");
  assert.match(rSep.detail, /separate-git-dir|not the primary checkout/iu);
  assert.match(rSep.next, /--source <primary-checkout>/u);
  assert.deepEqual(snapshotTree(sepWt), beforeSepWt);

  // Separate git dir literally named ".git" outside primary tree
  const sepHolder = join(dir, "holder");
  mkdirSync(sepHolder);
  const sepDotGit = join(sepHolder, ".git");
  const sepWork2 = join(dir, "sep-work-2");
  const sepWt2 = join(dir, "sep-wt-2");
  git(["init", "-q", sepWork2, "--separate-git-dir", sepDotGit]);
  writeFileSync(join(sepWork2, "b.txt"), "2\n");
  git(["add", "b.txt"], sepWork2);
  git(["commit", "-qm", "init"], sepWork2);
  git(["worktree", "add", "-q", "-b", "wt2", sepWt2], sepWork2);

  const rSep2 = await preflightSetup({ config, target: sepWt2 });
  assert.equal(rSep2.ok, false);
  assert.equal(rSep2.reason, "setup-source-invalid");
  assert.match(rSep2.next, /--source <primary-checkout>/u);

  // B2: Separate git dir literally named ".git" whose holder also contains sibling repo work/
  const holderNonEmpty = join(dir, "holder-nonempty");
  mkdirSync(holderNonEmpty);
  const sepDotGit3 = join(holderNonEmpty, ".git");
  const sepWork3 = join(holderNonEmpty, "work");
  const sepWt3 = join(dir, "sep-wt-3");
  git(["init", "-q", sepWork3, "--separate-git-dir", sepDotGit3]);
  writeFileSync(join(sepWork3, "tracked.txt"), "hello\n");
  git(["add", "tracked.txt"], sepWork3);
  git(["commit", "-qm", "init"], sepWork3);
  git(["worktree", "add", "-q", "-b", "wt3", sepWt3], sepWork3);

  const rSep3 = await preflightSetup({ config, target: sepWt3 });
  assert.equal(rSep3.ok, false);
  assert.equal(rSep3.reason, "setup-source-invalid");
  assert.match(rSep3.detail, /separate-git-dir/iu);
  assert.match(rSep3.next, /--source <primary-checkout>/u);

  // F4 (R11): Reject when derived primary/.git dev/ino does not match common-dir fd
  const realRepo = join(dir, "real-repo");
  const fakeRepo = join(dir, "fake-repo");
  const r11Wt = join(dir, "r11-wt");
  git(["init", "-q", realRepo]);
  writeFileSync(join(realRepo, "a.txt"), "1\n");
  git(["add", "a.txt"], realRepo);
  git(["commit", "-qm", "init"], realRepo);
  git(["worktree", "add", "-q", "-b", "r11", r11Wt], realRepo);
  mkdirSync(join(fakeRepo, ".git"), { recursive: true });
  const rDotGitMismatch = await preflightSetup({
    config,
    target: r11Wt,
    git: (_cwd, args) => {
      if (args.includes("--git-common-dir")) return Buffer.from(join(realRepo, ".git") + "\n");
      return Buffer.from("worktree " + fakeRepo + "\0\0worktree " + r11Wt + "\0\0");
    },
    readFdPath: (fd) => {
      const actual = readlinkSync("/proc/self/fd/" + String(fd));
      if (actual === join(realRepo, ".git")) return join(fakeRepo, ".git");
      return actual;
    },
  });
  assert.equal(rDotGitMismatch.ok, false);
  assert.equal(rDotGitMismatch.reason, "setup-source-invalid");
  assert.match(rDotGitMismatch.detail, /\.git directory does not match/iu);
});

void test("WL-setup-primary refuses target equal to primary including via symlink", async (t) => {
  const dir = makeTempDir(t, "preflight-primary-");
  const { primary } = createRepoWithWorktree(dir);
  const config = makeConfig();
  const alias = join(dir, "primary-link");
  symlinkSync(primary, alias);

  const beforePrimary = snapshotTree(primary);

  const direct = await preflightSetup({ config, source: primary, target: primary });
  assert.equal(direct.ok, false);
  assert.equal(direct.reason, "setup-target-is-primary");

  const viaSymlink = await preflightSetup({ config, source: primary, target: alias });
  assert.equal(viaSymlink.ok, false);
  assert.equal(viaSymlink.reason, "setup-target-is-primary");

  const omittedSource = await preflightSetup({ config, target: primary });
  assert.equal(omittedSource.ok, false);
  assert.equal(omittedSource.reason, "setup-target-is-primary");

  assert.deepEqual(snapshotTree(primary), beforePrimary);
});

void test("B1 rejects primary subdirs, linked-wt subdirs, and primary ancestors while allowing linked worktrees under primary", async (t) => {
  const dir = makeTempDir(t, "preflight-b1-");
  const { primary, target } = createRepoWithWorktree(dir);
  const config = makeConfig({ steps: [] });

  // Subdirectory inside primary checkout
  const primarySub = join(primary, "packages", "sub");
  mkdirSync(primarySub, { recursive: true });
  const rSubFallback = await preflightSetup({ config, target: primarySub });
  assert.equal(rSubFallback.ok, false);
  assert.equal(rSubFallback.reason, "setup-target-is-primary");

  const rSubExplicit = await preflightSetup({ config, source: primary, target: primarySub });
  assert.equal(rSubExplicit.ok, false);
  assert.equal(rSubExplicit.reason, "setup-target-is-primary");

  // Subdirectory inside linked worktree
  const wtSub = join(target, "nested");
  mkdirSync(wtSub, { recursive: true });
  const rWtSub = await preflightSetup({ config, target: wtSub });
  assert.equal(rWtSub.ok, false);
  assert.equal(rWtSub.reason, "setup-target-invalid");
  assert.match(rWtSub.detail, new RegExp(target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "u"));

  // Ancestor of primary checkout
  const rAncestorExplicit = await preflightSetup({ config, source: primary, target: dir });
  assert.equal(rAncestorExplicit.ok, false);
  assert.equal(rAncestorExplicit.reason, "setup-target-invalid");
  assert.match(rAncestorExplicit.detail, /ancestor/iu);

  // Legitimate linked worktree inside <primary>/.worktrees/wt-1
  const nestedWt = join(primary, ".worktrees", "wt-1");
  mkdirSync(join(primary, ".worktrees"), { recursive: true });
  git(["worktree", "add", "-q", "-b", "nested-wt", nestedWt], primary);
  const rNestedFallback = await preflightSetup({ config, target: nestedWt });
  assert.equal(rNestedFallback.ok, true);
  assert.equal(rNestedFallback.canonicalTarget, nestedWt);

  const rNestedExplicit = await preflightSetup({ config, source: primary, target: nestedWt });
  assert.equal(rNestedExplicit.ok, true);
  assert.equal(rNestedExplicit.canonicalTarget, nestedWt);
});

void test("WL-setup-required-files fails before any write on missing source or escaping symlink", async (t) => {
  const dir = makeTempDir(t, "preflight-req-");
  const { primary, target } = createRepoWithWorktree(dir);
  const outside = join(dir, "outside-secret.txt");
  writeFileSync(outside, "OUTSIDE_SECRET_CONTENT");

  // Missing last required source
  rmSync(join(primary, "config/app.env"));
  const beforeTarget = snapshotTree(target);
  const rMissing = await preflightSetup({ config: makeConfig(), source: primary, target });
  assert.equal(rMissing.ok, false);
  assert.equal(rMissing.reason, "setup-source-missing");
  assert.equal(rMissing.stepId, "copy-env");
  assert.equal(rMissing.path, "config/app.env");
  assert.ok(!rMissing.detail.includes("SECRET_ENV"));
  assert.deepEqual(snapshotTree(target), beforeTarget);

  // missing: "skip" records skipped source
  const skipConfig = makeConfig({
    steps: [
      {
        kind: "copy",
        id: "copy-opt",
        from: "primary",
        paths: [".env.local", "config/app.env"],
        existing: "preserve",
        missing: "skip",
      },
    ],
  });
  const rSkip = await preflightSetup({ config: skipConfig, source: primary, target });
  assert.equal(rSkip.ok, true);
  assert.deepEqual(rSkip.skippedSources, [
    { stepId: "copy-opt", kind: "copy", relPath: "config/app.env" },
  ]);
  assert.equal(rSkip.requiredSources.length, 1);

  // Verified symlink inside primary succeeds
  symlinkSync(join(primary, ".env.local"), join(primary, "config/app.env"));
  const rInTreeLink = await preflightSetup({ config: makeConfig(), source: primary, target });
  assert.equal(rInTreeLink.ok, true);
  const entry = rInTreeLink.requiredSources.find((s) => s.relPath === "config/app.env");
  assert.equal(entry?.isSymlink, true);

  // Source symlink escaping primary fails even with existing destination and missing: "skip"
  rmSync(join(primary, "config/app.env"));
  symlinkSync(outside, join(primary, "config/app.env"));
  writeFileSync(join(target, "config-existing"), "keep");
  const rEscape = await preflightSetup({ config: skipConfig, source: primary, target });
  assert.equal(rEscape.ok, false);
  assert.equal(rEscape.reason, "setup-symlink-escape");
  assert.ok(!rEscape.detail.includes("OUTSIDE_SECRET_CONTENT"));

  // Dangling symlink escaping primary fails even with missing: "skip"
  rmSync(join(primary, "config/app.env"));
  symlinkSync(join(dir, "nonexistent-outside.txt"), join(primary, "config/app.env"));
  const rDanglingEscape = await preflightSetup({ config: skipConfig, source: primary, target });
  assert.equal(rDanglingEscape.ok, false);
  assert.equal(rDanglingEscape.reason, "setup-symlink-escape");

  // FIFO source fails cleanly without hanging
  rmSync(join(primary, "config/app.env"));
  execFileSync("mkfifo", [join(primary, "config/app.env")]);
  const rFifo = await preflightSetup({ config: makeConfig(), source: primary, target });
  assert.equal(rFifo.ok, false);
  assert.equal(rFifo.reason, "setup-source-invalid");

  // Directory used as copy source fails cleanly
  rmSync(join(primary, "config/app.env"));
  mkdirSync(join(primary, "config/app.env"));
  const rDir = await preflightSetup({ config: makeConfig(), source: primary, target });
  assert.equal(rDir.ok, false);
  assert.equal(rDir.reason, "setup-source-invalid");
});

void test("WL-setup-exclusions blocks source symlink resolving to excluded record file", async (t) => {
  const dir = makeTempDir(t, "preflight-excl-");
  const { primary, target } = createRepoWithWorktree(dir);
  const config = makeConfig({
    steps: [
      {
        kind: "copy",
        id: "copy-alias",
        from: "primary",
        paths: ["sneaky-alias.json"],
        existing: "overwrite",
        missing: "fail",
      },
    ],
  });
  symlinkSync(join(primary, ".worktree/records/lease.json"), join(primary, "sneaky-alias.json"));

  const beforeTarget = snapshotTree(target);
  const res = await preflightSetup({ config, source: primary, target });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "setup-exclusion-violation");
  assert.match(res.detail, /\.worktree\/records\/lease\.json/u);
  assert.deepEqual(snapshotTree(target), beforeTarget);

  // F4 (R16): merge.sourceDir symlink resolving to excluded directory
  symlinkSync(join(primary, ".worktree/records"), join(primary, "merge-excl-alias"));
  const mergeConfig = makeConfig({
    steps: [
      {
        kind: "merge",
        id: "merge-alias",
        from: "primary",
        sourceDir: "merge-excl-alias",
        targetDir: "out",
        missing: "fail",
        fileMode: 0o600,
        dirMode: 0o700,
        symlinks: "preserve",
      },
    ],
  });
  const rMergeExcl = await preflightSetup({ config: mergeConfig, source: primary, target });
  assert.equal(rMergeExcl.ok, false);
  assert.equal(rMergeExcl.reason, "setup-exclusion-violation");
  assert.match(rMergeExcl.detail, /\.worktree\/records/u);
  assert.deepEqual(snapshotTree(target), beforeTarget);
});

void test("rejects /tmp and tmpfs worktree targets unless explicitly allowed", async (t) => {
  const dir = makeTempDir(t, "preflight-tmp-");
  const { primary, target } = createRepoWithWorktree(dir);
  const config = makeConfig({ steps: [] });

  const rTmpPath = await preflightSetup({
    config,
    source: primary,
    target: "/tmp/nonexistent-wt-check",
  });
  assert.equal(rTmpPath.ok, false);
  assert.equal(rTmpPath.reason, "setup-target-tmp");

  // Symlink outside /tmp pointing into /tmp
  const tmpLink = join(dir, "to-tmp");
  symlinkSync("/tmp", tmpLink);
  const rTmpLink = await preflightSetup({
    config,
    source: primary,
    target: tmpLink,
  });
  assert.equal(rTmpLink.ok, false);
  assert.equal(rTmpLink.reason, "setup-target-tmp");

  // Non-/tmp target on tmpfs mount via injected fdinfo/mountinfo
  const rTmpfs = await preflightSetup({
    config,
    source: primary,
    target,
    platform: "linux",
    readFdinfo: () => "pos:\t0\nflags:\t02100000\nmnt_id:\t42\n",
    readMountinfo: () => "42 1 0:30 / /run rw,nosuid,nodev - tmpfs tmpfs rw\n",
  });
  assert.equal(rTmpfs.ok, false);
  assert.equal(rTmpfs.reason, "setup-target-tmp");
  assert.match(rTmpfs.detail, /tmpfs/u);

  // Non-tmpfs mount succeeds
  const rExt4 = await preflightSetup({
    config,
    source: primary,
    target,
    platform: "linux",
    readFdinfo: () => "pos:\t0\nflags:\t02100000\nmnt_id:\t99\n",
    readMountinfo: () => "99 1 8:1 / /home rw,relatime - ext4 /dev/sda1 rw\n",
  });
  assert.equal(rExt4.ok, true);

  // B3: fail closed when fdinfo throws or mnt_id is absent in mountinfo on Linux
  const rFdinfoThrow = await preflightSetup({
    config,
    source: primary,
    target,
    platform: "linux",
    readFdinfo: () => {
      throw new Error("EACCES");
    },
  });
  assert.equal(rFdinfoThrow.ok, false);
  assert.equal(rFdinfoThrow.reason, "setup-target-invalid");
  assert.match(rFdinfoThrow.detail, /fdinfo/iu);

  const rMissingMntId = await preflightSetup({
    config,
    source: primary,
    target,
    platform: "linux",
    readFdinfo: () => "pos:\t0\nmnt_id:\t999999\n",
    readMountinfo: () => "1 1 8:1 / / rw - ext4 /dev/sda1 rw\n",
  });
  assert.equal(rMissingMntId.ok, false);
  assert.equal(rMissingMntId.reason, "setup-target-invalid");
  assert.match(rMissingMntId.detail, /999999/u);
});

void test("F3 forwards readFdPath and platform into merge sourceDir verification", async (t) => {
  const dir = makeTempDir(t, "preflight-f3-");
  const { primary, target } = createRepoWithWorktree(dir);
  mkdirSync(join(primary, ".state"), { recursive: true });
  const config = makeConfig({
    steps: [
      {
        kind: "merge",
        id: "m",
        from: "primary",
        sourceDir: ".state",
        targetDir: ".state",
        missing: "fail",
        fileMode: 0o600,
        dirMode: 0o700,
        symlinks: "preserve",
      },
    ],
  });
  let calls = 0;
  const res = await preflightSetup({
    config,
    source: primary,
    target,
    platform: "linux",
    readFdinfo: () => "mnt_id:\t99\n",
    readMountinfo: () => "99 1 8:1 / /home rw - ext4 /dev/sda1 rw\n",
    readFdPath: (fd) => {
      calls++;
      return readlinkSync("/proc/self/fd/" + String(fd));
    },
  });
  assert.equal(res.ok, true);
  assert.equal(calls, 3);
});

void test("loadSetupConfig rejects FIFO config file without hanging", (t) => {
  const dir = makeTempDir(t, "setup-cfg-fifo-");
  const fifoPath = join(dir, "cfg.fifo");
  execFileSync("mkfifo", [fifoPath]);
  const rFifo = loadSetupConfig(fifoPath);
  assert.equal(rFifo.ok, false);
  assert.match(rFifo.detail, /regular file/iu);
});
