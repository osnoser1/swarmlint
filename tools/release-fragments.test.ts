import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { runCommand } from "./git.ts";

const manifest = "packages/swarmready/package.json";
const initialChangelog = "# Changelog\n\n## 0.2.1\n\n### Fixed\n\n- Prior fix.\n";

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "swarmready-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function git(...args: string[]) {
    const result = runCommand("git", args, root);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function write(file: string, content: string) {
    writeFileSync(path.join(root, file), content);
  }
  function commit() {
    git("add", ".");
    git("commit", "-qm", "Fixture");
  }
  function cli(...args: string[]) {
    return runCommand(process.execPath, ["tools/release-fragments.ts", ...args], root);
  }
  function ok(...args: string[]) {
    const result = cli(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout.trim();
  }
  function fails(message: RegExp, ...args: string[]) {
    const result = cli(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim().split("\n").length, 1);
    assert.match(result.stderr, message);
  }
  mkdirSync(path.join(root, "tools"));
  for (const file of ["release-fragments.ts", "git.ts", "diagnostic.ts"])
    cpSync(new URL(file, import.meta.url), path.join(root, "tools", file));
  mkdirSync(path.join(root, "packages/swarmready"), { recursive: true });
  write("package.json", '{"type":"module"}\n');
  write(manifest, '{\n  "version": "0.2.1"\n}\n');
  write("CHANGELOG.md", initialChangelog);
  git("init", "-qb", "main");
  git("config", "user.email", "fixture@localhost");
  git("config", "user.name", "Fixture");
  commit();
  return { root, git, write, commit, ok, fails };
}

await test("checks the first merge parent when main advances after the event", (t) => {
  const { git, write, commit, ok, fails } = fixture(t);
  const staleBase = git("rev-parse", "HEAD");
  git("switch", "-qc", "topic");
  write("packages/swarmready/topic.ts", "export {};\n");
  commit();
  git("switch", "main");
  write("packages/swarmready/base.ts", "export {};\n");
  ok("--add", "patch", "Fixed", "Fix release output.");
  commit();
  git("merge", "--no-ff", "--no-edit", "topic");
  ok("--base", staleBase);
  fails(/missing change fragment\. Run pnpm changes:add/u, "--base", "HEAD^1");
});

await test("distinguishes unstaged fragments, hand edits, weakened bumps and invalid skips", (t) => {
  const { git, write, commit, ok, fails } = fixture(t);
  write("packages/swarmready/topic.ts", "export {};\n");
  fails(/missing change fragment/u, "--base", "HEAD");
  fails(/at least three words/u, "--add", "skip", "Changed", "Tests");
  const skip = ok("--add", "skip", "Changed", "Tests only changed.");
  fails(/unstaged change fragment.*git add/u, "--base", "HEAD");
  git("add", "--", skip);
  assert.equal(ok("--base", "HEAD"), "");
  write("CHANGELOG.md", `${initialChangelog}\n- Hand edit.\n`);
  fails(/CHANGELOG\.md.*outside a generated release/u, "--base", "HEAD");
  git("restore", "CHANGELOG.md");
  const inherited = ok("--add", "minor", "Added", "Add release command.");
  commit();
  write(inherited, "---\nbump: skip\nsection: Changed\n---\n\nTests only changed.\n");
  fails(/pending fragment edited.*git restore/u, "--base", "HEAD");
  git("restore", inherited);
  git("rm", inherited);
  fails(/restore pending fragments/u, "--base", "HEAD");
});

await test("independent fragments merge and produce a deterministic sectioned 0.x release", (t) => {
  const { root, git, commit, ok, fails } = fixture(t);
  git("switch", "-qc", "topic/a");
  const breaking = ok("--add", "major", "Changed", "Replace the old API.");
  assert.match(breaking, /^changes\/topic-a-[a-f0-9-]{36}\.md$/u);
  commit();
  git("switch", "-qc", "topic-a", "main");
  const patch = ok("--add", "patch", "Fixed", "Repair output.");
  assert.notEqual(breaking, patch);
  ok("--add", "skip", "Changed", "Refactor tests only.");
  commit();
  git("merge", "--no-edit", "topic/a");

  assert.equal(ok("--prepare"), "0.3.0");
  git("add", "-A");
  assert.equal(ok("--base", "HEAD"), "");
  assert.equal(
    readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
    "# Changelog\n\n## 0.3.0\n\n### Changed\n\n- Replace the old API.\n\n### Fixed\n\n- Repair output.\n\n" +
      initialChangelog.slice("# Changelog\n\n".length),
  );
  const release = git("diff", "HEAD");
  git("restore", "--source=HEAD", "--staged", "--worktree", ".");
  assert.equal(ok("--prepare"), "0.3.0");
  assert.equal(git("diff", "HEAD"), release);
  writeFileSync(path.join(root, "CHANGELOG.md"), initialChangelog);
  fails(/outside a generated release/u, "--base", "HEAD");
});
