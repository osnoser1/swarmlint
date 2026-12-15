import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  watch,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

const script = fileURLToPath(new URL("retro-verify.ts", import.meta.url));
const modules = fileURLToPath(new URL("../node_modules", import.meta.url));

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "retro-test-"));
  const root = path.join(dir, "repo");
  const bin = path.join(dir, "bin");
  mkdirSync(root);
  mkdirSync(bin);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (cmd: string, args: string[], cwd = root) => runCommand(cmd, args, cwd);
  const git = (...args: string[]) => {
    const result = run("git", args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (file: string, contents: string) => writeFileSync(path.join(root, file), contents);
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "Fixture");
  };
  mkdirSync(path.join(root, "tools"));
  for (const file of [
    "release-fragments.ts",
    "release-fragment-parser.ts",
    "release-inputs.ts",
    "package-assets.ts",
    "git.ts",
    "diagnostic.ts",
  ])
    cpSync(new URL(file, import.meta.url), path.join(root, "tools", file));
  mkdirSync(path.join(root, "packages/swarmready"), { recursive: true });
  mkdirSync(path.join(root, "changes"));
  mkdirSync(path.join(root, "docs"));
  write(".gitignore", "node_modules/\n");
  write("package.json", '{"type":"module"}\n');
  write("packages/swarmready/package.json", '{"version":"0.2.1"}\n');
  write("packages/swarmready/README.md", "initial\n");
  write("CHANGELOG.md", "# Changelog\n\n## 0.2.1\n\n### Fixed\n\n- Prior fix.\n");
  symlinkSync(modules, path.join(root, "node_modules"), "dir");
  git("init", "-qb", "main");
  git("config", "user.email", "fixture@localhost");
  git("config", "user.name", "Fixture");
  commit();
  const base = git("rev-parse", "HEAD");
  // Redirect only the canonical URL, just as the review reproduction does.
  git("config", `url.${root}.insteadOf`, "https://github.com/swarm-ax/swarmready.git");
  writeFileSync(
    path.join(bin, "pnpm"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/steps'\nif [ "$1" = install ]; then ln -s '${modules}' node_modules; fi\nexit 0\n`,
    { mode: 0o755 },
  );
  const verify = () => {
    const before = git("status", "--porcelain");
    const head = git("rev-parse", "HEAD");
    const result = run("env", [`PATH=${bin}:${process.env.PATH}`, process.execPath, script]);
    assert.equal(git("status", "--porcelain"), before);
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length, 2);
    assert.equal(git("for-each-ref", "refs/swarmready/retro-verify"), "");
    return result;
  };
  return {
    root,
    dir,
    bin,
    git,
    write,
    commit,
    base,
    verify,
    run,
    steps: () => readFileSync(path.join(dir, "steps"), "utf8").trim().split("\n"),
  };
}

await test("rejects a missing fragment after a predecessor is squash merged", (t) => {
  const { git, write, commit, verify } = fixture(t);
  git("switch", "-qc", "predecessor");
  write("changes/predecessor.md", "---\nbump: patch\nsection: Fixed\n---\n\n- Prior change.\n");
  write("packages/swarmready/predecessor.ts", "export {};\n");
  commit();
  git("switch", "-qc", "topic");
  write("packages/swarmready/README.md", "topic\n");
  commit();
  git("switch", "main");
  git("merge", "--squash", "predecessor");
  git("commit", "-qm", "Squash predecessor");
  git("switch", "topic");
  const result = verify();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing change fragment/);
  assert.equal(result.stderr.trim().split("\n").length, 1);
});

await test("accepts docs after a release despite stale origin/main", (t) => {
  const { git, write, commit, verify, run } = fixture(t);
  write(
    "changes/release.md",
    "---\nbump: patch\nsection: Fixed\n---\n\n- Repair the release validation.\n",
  );
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "-qc", "topic");
  write("docs/adopt.md", "Documentation.\n");
  commit();
  git("switch", "main");
  const result = run(process.execPath, ["tools/release-fragments.ts", "--prepare"]);
  assert.equal(result.status, 0, result.stderr);
  commit();
  git("switch", "topic");
  const verified = verify();
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(verified.stdout, "");
  assert.equal(verified.stderr, "");
});

await test("accepts documentation without origin/main", (t) => {
  const { git, write, commit, verify, steps } = fixture(t);
  git("switch", "-qc", "topic");
  write("docs/adopt.md", "Documentation.\n");
  commit();
  const result = verify();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(steps(), [
    "install --frozen-lockfile",
    "format:check",
    "check",
    "lint",
    "test",
    "test:pack",
  ]);
});

await test("rejects a change without a fragment", (t) => {
  const { git, write, commit, verify } = fixture(t);
  git("switch", "-qc", "topic");
  write("packages/swarmready/README.md", "New content.\n");
  commit();
  const result = verify();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing change fragment.*pnpm changes:add/);
});

await test("reports merge conflicts and cleans up", (t) => {
  const { git, write, commit, verify } = fixture(t);
  git("switch", "-qc", "topic");
  write("packages/swarmready/README.md", "Topic.\n");
  commit();
  git("switch", "main");
  write("packages/swarmready/README.md", "Main.\n");
  commit();
  git("switch", "topic");
  const result = verify();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /git rebase FETCH_HEAD/);
  assert.equal(result.stderr.trim().split("\n").length, 1);
});

await test("preserves a linked worktree index in a hook environment and during rebase exec", (t) => {
  const { root, dir, bin, git, write, commit, run } = fixture(t);
  git("branch", "topic");
  const linked = path.join(dir, "linked");
  git("worktree", "add", linked, "topic");
  const lg = (...args: string[]) => {
    const result = run("git", args, linked);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  mkdirSync(path.join(linked, "docs"), { recursive: true });
  writeFileSync(path.join(linked, "docs/topic.md"), "committed\n");
  lg("add", ".");
  lg("commit", "-qm", "Topic");
  write("docs/base.md", "base\n");
  commit();
  writeFileSync(path.join(linked, "staged.txt"), "staged only\n");
  lg("add", "staged.txt");
  writeFileSync(path.join(linked, "staged.txt"), "unstaged\n");
  const before = [
    lg("rev-parse", "HEAD"),
    lg("symbolic-ref", "HEAD"),
    lg("write-tree"),
    lg("status", "--porcelain=v2"),
  ];
  const gitDir = lg("rev-parse", "--absolute-git-dir");
  const index = lg("rev-parse", "--path-format=absolute", "--git-path", "index");
  const result = run(
    "env",
    [
      `PATH=${bin}:${process.env.PATH}`,
      `GIT_DIR=${gitDir}`,
      `GIT_INDEX_FILE=${index}`,
      `GIT_WORK_TREE=${linked}`,
      process.execPath,
      script,
    ],
    linked,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    [
      lg("rev-parse", "HEAD"),
      lg("symbolic-ref", "HEAD"),
      lg("write-tree"),
      lg("status", "--porcelain=v2"),
    ],
    before,
  );
  lg("reset", "--hard");
  const rebase = run(
    "env",
    [
      `PATH=${bin}:${process.env.PATH}`,
      "git",
      "-c",
      "rebase.rescheduleFailedExec=false",
      "rebase",
      "-x",
      `node '${script}'`,
      "main",
    ],
    linked,
  );
  assert.equal(rebase.status, 0, rebase.stderr);
  assert.equal(lg("symbolic-ref", "HEAD"), "refs/heads/topic");
  assert.equal(lg("rev-list", "--count", "--merges", "main..HEAD"), "0");
  assert.equal(lg("status", "--porcelain"), "");
  assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length, 3);
  assert.equal(git("for-each-ref", "refs/swarmready/retro-verify"), "");
  assert.ok(root);
});

await test("reports the test merge and the failing step's diagnostic", (t) => {
  const { bin, git, write, commit, verify } = fixture(t);
  git("switch", "-qc", "topic");
  write("docs/topic.md", "topic\n");
  commit();
  writeFileSync(
    path.join(bin, "pnpm"),
    "#!/bin/sh\nif [ \"$1\" = test ]; then echo 'specific failure' >&2; exit 1; fi\nexit 0\n",
    { mode: 0o755 },
  );
  const result = verify();
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /Test merge with target failed.*git worktree add.*pnpm test.*specific failure/,
  );
  assert.equal(result.stderr.trim().split("\n").length, 1);
});

await test("reports an unchanged head without mentioning pull refs", (t) => {
  const result = fixture(t).verify();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /nothing to verify/);
  assert.doesNotMatch(result.stdout, /refs\/pull/);
});

for (const [signal, code] of [
  ["SIGHUP", 129],
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  await test(`cleans up after ${signal}`, { timeout: 10000 }, async (t) => {
    const { bin, dir, root, git, write, commit } = fixture(t);
    git("switch", "-qc", "topic");
    write("docs/topic.md", "topic\n");
    commit();
    const ready = path.join(dir, "ready");
    writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\ntouch '${ready}'\nexec sleep 30\n`, {
      mode: 0o755,
    });
    const readySignal = new Promise<void>((resolve) => {
      const watcher = watch(dir, (_event, name) => {
        if (name === "ready") {
          watcher.close();
          resolve();
        }
      });
      t.after(() => watcher.close());
    });
    const proc = spawn(process.execPath, [script], {
      cwd: root,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => proc.on("close", resolve));
    await readySignal;
    proc.kill(signal);
    assert.equal(await exited, code);
    assert.match(stderr, new RegExp(`Interrupted by ${signal}`));
    assert.equal(stderr.trim().split("\n").length, 1);
    assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length, 2);
    assert.equal(git("for-each-ref", "refs/swarmready/retro-verify"), "");
  });
}

await test("leaves another run's worktree and ref alone", (t) => {
  const { bin, git, write, commit, run } = fixture(t);
  git("switch", "-qc", "topic");
  write("docs/topic.md", "topic\n");
  commit();
  const other = mkdtempSync(path.join(os.tmpdir(), "swarmready-retro-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  git("update-ref", "refs/swarmready/retro-verify/other", "HEAD");
  git("worktree", "add", "--detach", path.join(other, "merge"), "HEAD");
  const result = run("env", [`PATH=${bin}:${process.env.PATH}`, process.execPath, script]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(path.join(other, "merge")), true);
  assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length, 3);
  assert.notEqual(git("for-each-ref", "refs/swarmready/retro-verify/other"), "");
});

await test("keeps the failing lines of a long diagnostic", (t) => {
  const { bin, git, write, commit, verify } = fixture(t);
  git("switch", "-qc", "topic");
  write("docs/topic.md", "topic\n");
  commit();
  writeFileSync(
    path.join(bin, "pnpm"),
    '#!/bin/sh\nif [ "$1" = test ]; then i=0; while [ $i -lt 3000 ]; do echo "ok $i passing"; i=$((i+1)); done; echo "not ok 7 specific failure" >&2; exit 1; fi\nexit 0\n',
    { mode: 0o755 },
  );
  const result = verify();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not ok 7 specific failure/);
  assert.doesNotMatch(result.stderr, /ok 12 passing/);
  assert.ok(result.stderr.length < 3000, `${result.stderr.length} bytes`);
});

await test("distinguishes shallow merge failures from conflicts", (t) => {
  const { root, dir, bin, git, write, commit, run } = fixture(t);
  git("switch", "-qc", "topic");
  write("docs/topic.md", "topic\n");
  commit();
  const clone = path.join(dir, "shallow");
  const cloned = run("git", [
    "clone",
    "--depth",
    "1",
    "--branch",
    "topic",
    `file://${root}`,
    clone,
  ]);
  assert.equal(cloned.status, 0, cloned.stderr);
  const config = run(
    "git",
    ["config", `url.${root}.insteadOf`, "https://github.com/swarm-ax/swarmready.git"],
    clone,
  );
  assert.equal(config.status, 0, config.stderr);
  const result = run("env", [`PATH=${bin}:${process.env.PATH}`, process.execPath, script], clone);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /git fetch --unshallow/);
  assert.match(result.stderr, /unrelated histories/);
  assert.doesNotMatch(result.stderr, /Merge conflict/);
  assert.equal(result.stderr.trim().split("\n").length, 1);
});
