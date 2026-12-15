import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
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
