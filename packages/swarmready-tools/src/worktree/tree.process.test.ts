import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync, inspectGit } from "../test/worktree-process.ts";
import { run } from "../tools/worktree.ts";
import type { Options } from "./gate.ts";
import { gate as processGate } from "./gates/checkout-process.ts";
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
  const inspect = async (options: Partial<Options> = {}, runner = inspectGit) => {
    const row = (
      await Promise.resolve(
        inventory(
          {
            repo,
            cwd: repo,
            refs: [],
            patterns: [],
            defaultBranch: "main",
            now: () => now,
            minIdleHours: 24,
            ignored: { disposable: ["ignored/*"] },
            // The ownership and process gates run after the tree gates.
            ownership: "none",
            processes: () => [],
            ...options,
          },
          runner,
        ),
      )
    ).find((r) => r.path === tree);
    assert.ok(row);
    assert.equal(row.verdict, "keep");
    return row;
  };
  // A clean tree reaches the publication gate, which keeps an attached branch without a forge.
  const pending = async () => assert.equal((await inspect()).reason, "unknown-pr");
  const remove = () =>
    main(
      "-c",
      "status.showUntrackedFiles=normal",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.ignoreCase=false",
      "-c",
      "core.trustctime=true",
      "-c",
      "core.checkStat=default",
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
  void test("WL-tracked-edits " + mode, async (t) => {
    const { local, index, file, inspect, prime, pending, remove } = fixture(t);
    if (mode.includes("fsmonitor")) prime();
    if (mode.startsWith("late")) await pending();
    writeFileSync(file, "preserve");
    if (mode === "staged") local("add", "file");
    const before = readFileSync(index);
    if (mode.startsWith("late")) assert.throws(remove);
    else {
      const row = await inspect();
      assert.equal(row.reason, "tracked-edits");
      assert.match(row.next, diagnostic);
      assert.deepEqual(readFileSync(index), before);
    }
    assert.equal(readFileSync(file, "utf8"), "preserve");
  });
}
for (const mode of ["default", "repository", "worktree", "fsmonitor", "ignoreCase", "dotGit"]) {
  for (const late of [false, true])
    void test("WL-untracked-files " + mode + (late ? " late" : ""), async (t) => {
      const { tree, local, inspect, pending, remove, prime } = fixture(t);
      if (mode === "repository") local("config", "status.showUntrackedFiles", "no");
      if (mode === "worktree") {
        local("config", "extensions.worktreeConfig", "true");
        local("config", "--worktree", "status.showUntrackedFiles", "no");
      }
      if (mode === "fsmonitor") prime();
      const insensitive = mode === "ignoreCase" || mode === "dotGit";
      // capability: A case-insensitive volume cannot hold both spellings.
      if (insensitive && existsSync(join(tree, "FILE"))) {
        t.skip("Checkout filesystem is case-insensitive");
        return;
      }
      if (insensitive) local("config", "core.ignoreCase", "true");
      if (late) await pending();
      if (mode === "dotGit") mkdirSync(join(tree, ".GIT"));
      const file = join(
        tree,
        mode === "ignoreCase" ? "FILE" : mode === "dotGit" ? ".GIT/notes" : "new\nfile",
      );
      writeFileSync(file, "preserve");
      if (late) assert.throws(remove);
      else {
        const row = await inspect();
        assert.equal(row.reason, "untracked-files");
        if (insensitive)
          assert.ok(
            execFileSync("sh", ["-c", row.next], { encoding: "utf8" }).includes(
              relative(tree, file),
            ),
          );
        assert.match(row.next, diagnostic);
      }
      assert.equal(readFileSync(file, "utf8"), "preserve");
    });
}
for (const flag of ["assume-unchanged", "skip-worktree"])
  void test("WL-hidden-index-edits " + flag, async (t) => {
    const { local, file, inspect } = fixture(t);
    local("update-index", "--" + flag, "file");
    writeFileSync(file, "changed");
    assert.equal((await inspect()).reason, "hidden-index-edits");
  });
void test("WL-clean-sparse-checkout", async (t) => {
  const { local, admin, inspect, pending, tree } = fixture(t);
  local("sparse-checkout", "set", "--cone", "included");
  assert.ok(!existsSync(join(tree, "out", "data")));
  await pending();
  local("update-index", "--skip-worktree", "file");
  assert.equal((await inspect()).reason, "hidden-index-edits");
  rmSync(join(tree, "file"));
  assert.equal((await inspect()).reason, "hidden-index-edits");
  local("update-index", "--no-skip-worktree", "file");
  local("restore", "file");
  await pending();
  rmSync(join(admin, "info", "sparse-checkout"));
  assert.equal((await inspect()).reason, "hidden-index-edits");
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
  void test("WL-git-operation " + marker, async (t) => {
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
    assert.equal((await inspect()).reason, "git-operation");
  });
void test("WL-recent-activity ignored files and Git metadata", async (t) => {
  const { ignored, index, now, inspect, pending, repo } = fixture(t);
  const file = join(ignored, "cache");
  writeFileSync(file, "old");
  await pending();
  for (const path of [file, index]) {
    const old = lstatSync(path).mtime;
    const recent = new Date(now - hour);
    utimesSync(path, recent, recent);
    assert.equal((await inspect()).reason, "recent-activity");
    assert.equal((await inspect({ minIdleHours: 0.5 })).reason, "unknown-pr");
    utimesSync(path, old, old);
  }
  const args = ["inventory", "--repo-dir", repo, "--default-branch", "main", "--min-idle-hours"];
  t.mock.method(processGate, "check", () => undefined);
  assert.match(JSON.stringify(await run([...args, "1"])), /recent-activity/u);
  assert.doesNotMatch(JSON.stringify(await run([...args, "0"])), /recent-activity/u);
  await assert.rejects(async () => run([...args, "1", "--walk-budget-ms", "-1"]));
});
void test("WL-incomplete-tree-inspection deadline and unreadable ignored directory", async (t) => {
  const { inspect, ignored, pending } = fixture(t);
  let tick = 0;
  const row = await inspect({ walkBudgetMs: 2, monotonic: () => tick++ });
  assert.equal(row.reason, "inspection-incomplete");
  assert.match(row.next, /worktree inventory.*--min-idle-hours 24 --walk-budget-ms 2 /u);
  tick = 0;
  assert.equal(
    (await inspect({ walkBudgetMs: 500, monotonic: () => tick++ })).reason,
    "unknown-pr",
  );
  chmodSync(ignored, 0);
  try {
    const denied = await inspect();
    assert.equal(denied.reason, "inspection-incomplete");
    assert.match(denied.next, /worktree inventory/u);
  } finally {
    chmodSync(ignored, 0o755);
  }
  await pending();
});
for (const kind of [
  "registered",
  "registered without pointer",
  "clone",
  "bare",
  "gitlink",
  "submodule",
  "removed submodule",
  "foreign worktree",
])
  void test("WL-nested-repository " + kind, async (t) => {
    const { main, local, repo, ignored, admin, inspect } = fixture(t);
    const path = join(ignored, "child");
    if (kind.startsWith("registered")) {
      main("worktree", "add", "--detach", path);
      if (kind === "registered without pointer") {
        writeFileSync(join(path, "work"), "unpublished notes");
        rmSync(join(path, ".git"));
      }
    } else if (kind === "foreign worktree") {
      const foreign = join(repo, "foreign");
      main("clone", repo, foreign);
      main("-C", foreign, "worktree", "add", "--detach", path);
    } else if (kind === "gitlink")
      local("update-index", "--add", "--cacheinfo", "160000", local("rev-parse", "HEAD"), "child");
    else if (kind.endsWith("submodule")) {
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
      if (kind === "removed submodule") {
        const sha = local("-C", "child", "rev-parse", "HEAD");
        local("rm", "-f", "child");
        local("commit", "-m", "remove child");
        assert.equal(local("status", "--porcelain"), "");
        assert.equal(
          local(
            "--work-tree=.",
            "--git-dir=" + join(admin, "modules", "child"),
            "cat-file",
            "-t",
            sha,
          ),
          "commit",
        );
      }
    } else main("clone", ...(kind === "bare" ? ["--bare"] : []), repo, path);
    const row = await inspect();
    // Git in a nested checkout without a pointer climbs to this checkout's
    // admin. The identity lookup finds that pointer and keeps every
    // registration before the descendant check runs.
    if (kind === "registered without pointer") {
      assert.equal(row.reason, "unreadable-git-identity");
      assert.ok(row.next.includes(path), row.next);
      return;
    }
    assert.equal(row.reason, "nested-repository");
    if (kind === "removed submodule" || kind === "foreign worktree") {
      assert.ok(row.next.includes(admin));
      const matches = execFileSync("sh", ["-c", row.next], { encoding: "utf8" }).trim().split("\n");
      assert.deepEqual(matches, [
        kind === "removed submodule"
          ? join(admin, "modules", "child", "objects")
          : join(path, ".git"),
      ]);
    }
  });
void test("WL-lfs-storage-in-checkout common, relative, linked and admin stores", async (t) => {
  const { tree, admin, repo, local, ignored, inspect, pending, remove } = fixture(t);
  const common = join(repo, ".git"),
    store = join(common, "lfs", "objects");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "object"), "saved");
  await pending();
  symlinkSync(ignored, join(common, "alias"));
  local("config", "extensions.worktreeConfig", "true");
  for (const path of [tree, relative(common, admin), "alias/lfs"]) {
    local("config", "--worktree", "lfs.storage", path);
    const row = await inspect();
    assert.equal(row.reason, "lfs-storage-in-checkout");
    assert.match(row.next, / lfs env$/u);
  }
  local("config", "--worktree", "--unset", "lfs.storage");
  await pending();
  remove();
  assert.equal(readFileSync(join(store, "object"), "utf8"), "saved");
});
void test("WL-clean-idle stale stat data survives repeated inspection", async (t) => {
  const { file, index, pending, admin } = fixture(t);
  utimesSync(file, 1, 1);
  const snapshot = () => [
    readFileSync(index),
    lstatSync(index, { bigint: true }).mtimeNs,
    lstatSync(admin).mtimeMs,
  ];
  const before = snapshot();
  await pending();
  await pending();
  assert.deepEqual(snapshot(), before);
});

void test("WL-hidden-index-edits outside sparse patterns despite clean status", async (t) => {
  const { local, tree, inspect } = fixture(t);
  local("sparse-checkout", "set", "--cone", "included");
  local("config", "--worktree", "sparse.expectFilesOutsideOfPatterns", "true");
  mkdirSync(join(tree, "out"), { recursive: true });
  writeFileSync(join(tree, "out", "data"), "local edits");
  assert.equal(local("status", "--porcelain"), "");
  assert.equal((await inspect()).reason, "hidden-index-edits");
});

void test("WL-incomplete-tree-inspection Git read failure blocks later gates", async (t) => {
  const { inspect } = fixture(t);
  const row = await inspect({}, (cwd, args) => {
    if (args.includes("status")) throw new Error("EIO");
    return inspectGit(cwd, args);
  });
  assert.equal(row.reason, "inspection-incomplete");
  assert.match(row.next, /worktree inventory/u);
});

void test("WL-clean-idle reuse verified admin and read config once", async (t) => {
  const { tree, inspect, local } = fixture(t);
  local("sparse-checkout", "set", "--cone", "included");
  let tick = 0;
  const calls: string[] = [];
  const row = await inspect(
    { now: () => 0, monotonic: () => tick++, walkBudgetMs: 2 },
    (cwd, args) => {
      if (cwd === tree) calls.push(args.join(" "));
      return inspectGit(cwd, args);
    },
  );
  assert.equal(row.reason, "recent-activity");
  assert.equal(calls.filter((c) => c.includes("--absolute-git-dir")).length, 1);
  assert.equal(calls.filter((c) => c.startsWith("config ")).length, 1);
});

for (const driver of ["clean", "process", "required", "equals"])
  void test("WL-tracked-edits suppress " + driver + " filter writes", async (t) => {
    const { tree, local, file, admin, inspect, repo } = fixture(t);
    const marker = join(admin, "marker");
    const filter = join(tree, "ignored", "filter");
    writeFileSync(
      filter,
      "#!/bin/sh\ntouch '" +
        marker +
        "'\n" +
        (driver === "process" ? "exit 1" : "printf base") +
        "\n",
      { mode: 0o755 },
    );
    const name = driver === "equals" ? "a=b" : "Test.Driver";
    writeFileSync(join(tree, ".gitattributes"), "file filter=" + name + "\n");
    local("add", ".gitattributes");
    local("commit", "-m", "attributes");
    if (driver === "equals") {
      appendFileSync(join(repo, ".git", "config"), '[filter "a=b"]\n clean = "' + filter + '"\n');
    } else {
      local("config", "extensions.worktreeConfig", "true");
      local(
        "config",
        "--worktree",
        "filter.Test.Driver." + (driver === "process" ? "process" : "clean"),
        filter,
      );
      if (driver === "required")
        local("config", "--worktree", "filter.Test.Driver.required", "true");
    }
    writeFileSync(file, "edit");
    utimesSync(file, 1, 1);
    const row = await inspect();
    assert.ok(!existsSync(marker));
    if (driver === "equals") {
      assert.equal(row.reason, "inspection-incomplete");
      assert.match(row.next, /config --get-regexp/u);
      return;
    }
    assert.match(row.next, /filter\.Test\.Driver\.clean= .*filter\.Test\.Driver\.process=/u);
    assert.equal(row.reason, "tracked-edits");
  });

for (const kind of ["ignore", "attributes"])
  void test("WL-untracked-files isolate XDG " + kind, async (t) => {
    const { tree, repo, file, inspect, local } = fixture(t);
    const xdg = join(repo, "xdg");
    mkdirSync(join(xdg, "git"), { recursive: true });
    writeFileSync(join(xdg, "git", kind), kind === "ignore" ? "private\n" : "file text\n");
    if (kind === "ignore") writeFileSync(join(tree, "private"), "local");
    else {
      writeFileSync(file, "base\n");
      local("commit", "-am", "newline");
      writeFileSync(file, "base\r\n");
    }
    const old = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = xdg;
    try {
      if (kind === "attributes")
        assert.match(
          (await inspectGit(tree, ["check-attr", "text", "--", "file"])).toString(),
          /unspecified/u,
        );
      assert.equal(
        (await inspect()).reason,
        kind === "ignore" ? "untracked-files" : "tracked-edits",
      );
    } finally {
      if (old === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = old;
    }
  });

void test("WL-incomplete-tree-inspection non-UTF-8 directory collides with a valid replacement character", async (t) => {
  const { ignored, main, repo, inspect, pending } = fixture(t);
  writeFileSync(join(ignored, "n\uFFFD"), "ordinary");
  await pending();
  const clone = join(ignored, "clone");
  main("clone", repo, clone);
  const raw = Buffer.concat([Buffer.from(join(ignored, "n")), Buffer.from([0xff])]);
  try {
    renameSync(clone, raw);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // capability: Some filesystems reject non-UTF-8 names.
    if (code === "EILSEQ" || code === "EINVAL") {
      t.skip("Filesystem rejects non-UTF-8 paths");
      return;
    }
    throw error;
  }
  const row = await inspect();
  assert.equal(row.reason, "inspection-incomplete");
  assert.match(row.next, /worktree inventory/u);
});

for (const key of ["excludesFile", "attributesFile"])
  void test("WL-untracked-files isolate included core." + key, async (t) => {
    const { tree, local, repo, inspect } = fixture(t);
    const rules = join(repo, "personal");
    const config = join(repo, "extra-config");
    writeFileSync(rules, key === "excludesFile" ? "private\n" : "file text\n");
    local("config", "--file", config, "core." + key, rules);
    local("config", "include.path", config);
    if (key === "excludesFile") {
      writeFileSync(join(tree, "private"), "preserve");
      assert.equal(local("status", "--porcelain"), "");
      const row = await inspect();
      assert.equal(row.reason, "untracked-files");
      assert.match(execFileSync("sh", ["-c", row.next], { encoding: "utf8" }), /\?\? private/u);
    } else {
      assert.equal(local("check-attr", "text", "--", "file"), "file: text: set");
      assert.equal(
        (await inspectGit(tree, ["check-attr", "text", "--", "file"])).toString().trim(),
        "file: text: unspecified",
      );
    }
  });

for (const [key, expected] of [
  ["XDG_CONFIG_HOME", "/dev/null"],
  ["GIT_ATTR_NOSYSTEM", "1"],
  ["LC_ALL", "C"],
] as const)
  void test("WL-clean-idle isolate " + key, async (t) => {
    const { tree } = fixture(t);
    const old = process.env[key];
    process.env[key] = "inherited";
    try {
      // Observe the Git child's environment without changing system attributes.
      const value = await inspectGit(tree, [
        "-c",
        'alias.probe=!printf "%s" "$' + key + '"',
        "probe",
      ]);
      assert.equal(value.toString(), expected);
    } finally {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  });

void test("WL-incomplete-tree-inspection required filter without a clean command", async (t) => {
  const { tree, local, file, inspect } = fixture(t);
  writeFileSync(join(tree, ".gitattributes"), "file filter=missing\n");
  local("add", ".gitattributes");
  local("commit", "-m", "attributes");
  local("config", "filter.missing.required", "true");
  utimesSync(file, 1, 1);
  const calls: string[] = [];
  const row = await inspect({}, (cwd, args) => {
    if (cwd === tree && (args.includes("status") || args.includes("config")))
      calls.push(args.join(" "));
    return inspectGit(cwd, args);
  });
  assert.equal(row.reason, "inspection-incomplete");
  assert.match(row.next, /^LC_ALL=C git .*config --get-regexp/u);
  assert.equal(calls.length, 3);
  assert.match(calls[0] ?? "", /--path/u);
  assert.doesNotMatch(calls[0] ?? "", /required/u);
  assert.match(calls[1] ?? "", /status/u);
  assert.match(calls[2] ?? "", /filter\.missing\.required/u);
  assert.doesNotMatch(calls[2] ?? "", /--path/u);
});

void test("WL-tracked-edits valueless required preserves clean and edited verdicts", async (t) => {
  const { tree, repo, file, local, inspect, pending } = fixture(t);
  const config = join(repo, ".git", "config");
  appendFileSync(config, '[filter "unused"]\n required\n');
  await pending();
  writeFileSync(join(tree, ".gitattributes"), "file filter=normalize\n");
  local("add", ".gitattributes");
  local("commit", "-m", "attributes");
  appendFileSync(config, '[filter "normalize"]\n clean = cat\n required\n');
  await pending();
  writeFileSync(file, "edit");
  const row = await inspect();
  assert.equal(row.reason, "tracked-edits");
  assert.match(row.next, diagnostic);
});

void test("WL-incomplete-tree-inspection non-UTF-8 filter under a UTF-8 caller", async (t) => {
  const { tree, repo, file, local, admin, inspect } = fixture(t);
  const driver = Buffer.from([0xff]);
  const marker = join(admin, "filter-ran");
  const filter = join(tree, "ignored", "normalize");
  writeFileSync(filter, "#!/bin/sh\ntouch '" + marker + "'\ncat >/dev/null\nprintf base\n", {
    mode: 0o755,
  });
  writeFileSync(
    join(tree, ".gitattributes"),
    Buffer.concat([Buffer.from("file filter="), driver, Buffer.from("\n")]),
  );
  local("add", ".gitattributes");
  local("commit", "-m", "attributes");
  appendFileSync(
    join(repo, ".git", "config"),
    Buffer.concat([
      Buffer.from('[filter "'),
      driver,
      Buffer.from('"]\n clean = "' + filter + '"\n'),
    ]),
  );
  writeFileSync(file, "edit");
  utimesSync(file, 1, 1);
  const old = process.env.LC_ALL;
  process.env.LC_ALL = "C.UTF-8";
  try {
    const row = await inspect();
    assert.ok(!existsSync(marker));
    assert.equal(row.reason, "inspection-incomplete");
    assert.match(row.next, /^LC_ALL=C git .*config --get-regexp/u);
    assert.equal(readFileSync(file, "utf8"), "edit");
  } finally {
    if (old === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = old;
  }
});

void test("WL-incomplete-tree-inspection status timeout keeps the inventory retry", async (t) => {
  const { local, inspect } = fixture(t);
  local("config", "filter.unused.required", "true");
  const row = await inspect({}, (cwd, args) => {
    if (args.includes("status")) throw new Error("spawnSync git ETIMEDOUT");
    return inspectGit(cwd, args);
  });
  assert.equal(row.reason, "inspection-incomplete");
  assert.match(row.next, /worktree inventory/u);
});

void test("WL-nested-repository diagnostic includes a direct admin .git", async (t) => {
  const { admin, inspect } = fixture(t);
  const path = join(admin, ".git");
  mkdirSync(path);
  const row = await inspect();
  assert.equal(row.reason, "nested-repository");
  assert.equal(execFileSync("sh", ["-c", row.next], { encoding: "utf8" }).trim(), path);
});

for (const [key, value] of [
  ["core.trustctime", "false"],
  ["core.checkStat", "minimal"],
] as const)
  void test("WL-tracked-edits same-size rewrite preserves mtime with " + key, async (t) => {
    const { tree, index, local, inspect } = fixture(t);
    const path = join(tree, ".gitignore");
    utimesSync(path, 1, 1);
    local("update-index", "--refresh");
    // Age the cached ctime of the first entry without sleeping for a clock tick.
    assert.equal(local("ls-files").split("\n")[0], ".gitignore");
    const bytes = readFileSync(index);
    const algorithm = local("rev-parse", "--show-object-format");
    const data = bytes.subarray(0, algorithm === "sha256" ? -32 : -20);
    data.writeUInt32BE(1, 12);
    writeFileSync(index, Buffer.concat([data, createHash(algorithm).update(data).digest()]));
    local("config", key, value);
    writeFileSync(path, "changed/\n");
    utimesSync(path, 1, 1);
    const row = await inspect();
    assert.equal(row.reason, "tracked-edits");
    assert.match(execFileSync("sh", ["-c", row.next], { encoding: "utf8" }), / M \.gitignore/u);
  });
