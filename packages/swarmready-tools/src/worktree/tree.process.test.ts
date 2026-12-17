import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";

import { run } from "../tools/worktree.ts";
import type { Options } from "./gate.ts";
import { inventory } from "./inventory.ts";

const hour = 3600000;
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tree-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo"),
    tree = join(root, "topic");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_SEQUENCE_EDITOR: "sed -i.bak '1s/pick/edit/'",
      },
    }).trim();
  git("init", "-b", "main", repo);
  const main = (...args: string[]) => git("-C", repo, ...args);
  main("config", "user.name", "Test");
  main("config", "user.email", "test@localhost");
  mkdirSync(join(repo, "out"));
  writeFileSync(join(repo, "out", "data"), "data");
  writeFileSync(join(repo, "file"), "base");
  writeFileSync(join(repo, ".gitignore"), "ignored/\n");
  main("add", ".");
  main("commit", "-m", "base");
  for (const msg of ["second", "third"]) main("commit", "--allow-empty", "-m", msg);
  main("worktree", "add", "-b", "topic", tree);
  const local = (...args: string[]) => git("-C", tree, ...args);
  const admin = local("rev-parse", "--absolute-git-dir");
  const index = join(admin, "index"),
    file = join(tree, "file"),
    ignored = join(tree, "ignored");
  mkdirSync(ignored);
  const now = Date.now() + 48 * hour;
  const inspect = (options: Partial<Options> = {}) => {
    const row = inventory({
      repo,
      cwd: repo,
      refs: [],
      patterns: [],
      defaultBranch: "main",
      now: () => now,
      minIdleHours: 24,
      ...options,
    }).find((r) => r.path === tree);
    assert.ok(row);
    assert.equal(row.verdict, "keep");
    return row;
  };
  const pending = () => assert.match(inspect().next, /worktree contract --json/u);
  const remove = () =>
    main(
      "-c",
      "status.showUntrackedFiles=normal",
      "-c",
      "core.fsmonitor=false",
      "worktree",
      "remove",
      tree,
    );
  const prime = () => {
    const hook = join(root, "monitor");
    writeFileSync(hook, "#!/bin/sh\nprintf 'token\\0'\n", { mode: 0o755 });
    local("config", "core.fsmonitor", hook);
    local("config", "core.untrackedCache", "true");
    local("config", "core.fsmonitorHookVersion", "2");
    local("status", "--porcelain");
    local("status", "--porcelain");
  };
  return {
    main,
    tree,
    repo,
    admin,
    index,
    file,
    ignored,
    local,
    now,
    inspect,
    pending,
    prime,
    remove,
  };
}
const diagnostic =
  /--no-optional-locks -c status.showUntrackedFiles=normal -c core.fsmonitor=false status --porcelain --untracked-files=all/u;
for (const mode of ["unstaged", "staged", "fsmonitor", "late fsmonitor"]) {
  void test("WL-tracked-edits " + mode, (t) => {
    const { local, index, file, inspect, prime, pending, remove } = fixture(t);
    if (mode.includes("fsmonitor")) prime();
    if (mode.startsWith("late")) pending();
    writeFileSync(file, "preserve");
    if (mode === "staged") local("add", "file");
    const before = readFileSync(index);
    if (mode.startsWith("late")) assert.throws(remove);
    else {
      const row = inspect();
      assert.equal(row.reason, "tracked-edits");
      assert.match(row.next, diagnostic);
      assert.deepEqual(readFileSync(index), before);
    }
    assert.equal(readFileSync(file, "utf8"), "preserve");
  });
}
for (const mode of ["default", "repository", "worktree", "fsmonitor"]) {
  for (const late of [false, true])
    void test("WL-untracked-files " + mode + (late ? " late" : ""), (t) => {
      const { tree, local, inspect, pending, remove, prime } = fixture(t);
      if (mode === "repository") local("config", "status.showUntrackedFiles", "no");
      if (mode === "worktree") {
        local("config", "extensions.worktreeConfig", "true");
        local("config", "--worktree", "status.showUntrackedFiles", "no");
      }
      if (mode === "fsmonitor") prime();
      if (late) pending();
      const file = join(tree, "new\nfile");
      writeFileSync(file, "preserve");
      if (late) assert.throws(remove);
      else {
        const row = inspect();
        assert.equal(row.reason, "untracked-files");
        assert.match(row.next, diagnostic);
      }
      assert.equal(readFileSync(file, "utf8"), "preserve");
    });
}
for (const flag of ["assume-unchanged", "skip-worktree"])
  void test("WL-hidden-index-edits " + flag, (t) => {
    const { local, file, inspect } = fixture(t);
    local("update-index", "--" + flag, "file");
    writeFileSync(file, "changed");
    assert.equal(inspect().reason, "hidden-index-edits");
  });
void test("WL-clean-sparse-checkout", (t) => {
  const { local, admin, inspect, pending, tree } = fixture(t);
  local("sparse-checkout", "set", "--cone", "included");
  assert.ok(!existsSync(join(tree, "out", "data")));
  pending();
  local("update-index", "--skip-worktree", "file");
  assert.equal(inspect().reason, "hidden-index-edits");
  rmSync(join(tree, "file"));
  assert.equal(inspect().reason, "hidden-index-edits");
  local("update-index", "--no-skip-worktree", "file");
  local("restore", "file");
  pending();
  rmSync(join(admin, "info", "sparse-checkout"));
  assert.doesNotMatch(inspect().next, /worktree contract/u);
});
for (const marker of [
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "sequencer",
  "BISECT_LOG",
  "BISECT_START",
  "paused rebase",
  "bisect",
])
  void test("WL-git-operation " + marker, (t) => {
    const { local, admin, inspect } = fixture(t);
    if (marker === "paused rebase") {
      local("rebase", "-i", "HEAD~2");
      assert.ok(existsSync(join(admin, "rebase-merge")));
    } else if (marker === "bisect") {
      local("update-ref", "refs/remotes/trusted/main", "HEAD");
      local("bisect", "start", "HEAD", "HEAD~2");
      assert.equal(local("rev-parse", "--abbrev-ref", "HEAD"), "HEAD");
      assert.equal(local("status", "--porcelain"), "");
      local("merge-base", "--is-ancestor", "HEAD", "refs/remotes/trusted/main");
    } else if (marker.startsWith("rebase") || marker === "sequencer")
      mkdirSync(join(admin, marker));
    else writeFileSync(join(admin, marker), local("rev-parse", "HEAD") + "\n");
    assert.equal(inspect().reason, "git-operation");
  });
void test("WL-recent-activity ignored files and Git metadata", (t) => {
  const { ignored, index, now, inspect, pending, repo } = fixture(t);
  const file = join(ignored, "cache");
  writeFileSync(file, "old");
  pending();
  for (const path of [file, index]) {
    const old = lstatSync(path).mtime;
    const recent = new Date(now - hour);
    utimesSync(path, recent, recent);
    assert.equal(inspect().reason, "recent-activity");
    assert.match(inspect({ minIdleHours: 0.5 }).next, /worktree contract/u);
    utimesSync(path, old, old);
  }
  const args = ["inventory", "--repo-dir", repo, "--default-branch", "main", "--min-idle-hours"];
  assert.match(JSON.stringify(run([...args, "1"])), /recent-activity/u);
  assert.doesNotMatch(JSON.stringify(run([...args, "0"])), /recent-activity/u);
  assert.throws(() => run([...args, "1", "--walk-budget-ms", "-1"]));
});
void test("WL-incomplete-tree-inspection deadline and unreadable ignored directory", (t) => {
  const { inspect, ignored, pending } = fixture(t);
  let tick = 0;
  const row = inspect({ walkBudgetMs: 2, monotonic: () => tick++ });
  assert.equal(row.reason, "inspection-incomplete");
  assert.match(row.next, /worktree inventory.*--min-idle-hours 24 --walk-budget-ms 2 /u);
  tick = 0;
  assert.match(inspect({ walkBudgetMs: 500, monotonic: () => tick++ }).next, /worktree contract/u);
  chmodSync(ignored, 0);
  try {
    const denied = inspect();
    assert.equal(denied.reason, "inspection-incomplete");
    assert.match(denied.next, /worktree inventory/u);
  } finally {
    chmodSync(ignored, 0o755);
  }
  pending();
});
for (const kind of ["registered", "clone", "bare", "gitlink", "submodule"])
  void test("WL-nested-repository " + kind, (t) => {
    const { main, local, repo, ignored, admin, inspect } = fixture(t);
    const path = join(ignored, "child");
    if (kind === "registered") main("worktree", "add", "--detach", path);
    else if (kind === "gitlink")
      local("update-index", "--add", "--cacheinfo", "160000", local("rev-parse", "HEAD"), "child");
    else if (kind === "submodule") {
      local("-c", "protocol.file.allow=always", "submodule", "add", repo, "child");
      local("commit", "-am", "add child");
      local(
        "-C",
        "child",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "--allow-empty",
        "-m",
        "local",
      );
      assert.ok(
        local("-C", "child", "rev-parse", "--absolute-git-dir").startsWith(
          join(admin, "modules") + "/",
        ),
      );
    } else main("clone", ...(kind === "bare" ? ["--bare"] : []), repo, path);
    assert.equal(inspect().reason, "nested-repository");
  });
void test("WL-lfs-storage-in-checkout common, relative, linked and admin stores", (t) => {
  const { tree, admin, repo, local, ignored, inspect, pending, remove } = fixture(t);
  const common = join(repo, ".git"),
    store = join(common, "lfs", "objects");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "object"), "saved");
  pending();
  symlinkSync(ignored, join(common, "alias"));
  local("config", "extensions.worktreeConfig", "true");
  for (const path of [tree, relative(common, admin), "alias/lfs"]) {
    local("config", "--worktree", "lfs.storage", path);
    const row = inspect();
    assert.equal(row.reason, "lfs-storage-in-checkout");
    assert.match(row.next, / lfs env$/u);
  }
  local("config", "--worktree", "--unset", "lfs.storage");
  pending();
  remove();
  assert.equal(readFileSync(join(store, "object"), "utf8"), "saved");
});
void test("WL-clean-idle stale stat data survives repeated inspection", (t) => {
  const { file, index, pending, admin } = fixture(t);
  utimesSync(file, 1, 1);
  const snapshot = () => [
    readFileSync(index),
    lstatSync(index, { bigint: true }).mtimeNs,
    lstatSync(admin).mtimeMs,
  ];
  const before = snapshot();
  pending();
  pending();
  assert.deepEqual(snapshot(), before);
});
