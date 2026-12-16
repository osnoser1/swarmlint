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
    return result.stderr.trim();
  }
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
  symlinkSync(
    fileURLToPath(new URL("../node_modules", import.meta.url)),
    path.join(root, "node_modules"),
    "dir",
  );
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

await test("consumes all pending skips without changing release files", (t) => {
  const { root, git, commit, ok, fails } = fixture(t);
  const first = ok("--add", "--package", "swarmready", "skip", "Changed", "Tests changed only.");
  const second = ok(
    "--add",
    "--package",
    "swarmready",
    "skip",
    "Fixed",
    "Internal tooling changed.",
  );
  commit();
  fails(/No releasable fragments/u, "--prepare");
  assert.equal(ok("--consume-skips"), "");
  assert.equal(readFileSync(path.join(root, manifest), "utf8"), '{\n  "version": "0.2.1"\n}\n');
  assert.equal(readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), initialChangelog);
  assert.equal(
    git("status", "--porcelain"),
    [first, second]
      .sort()
      .map((file) => `D  ${file}`)
      .join("\n"),
  );
  assert.equal(ok("--base", "HEAD"), "");
  git("restore", "--source=HEAD", "--staged", "--worktree", "--", second);
  fails(/restore pending fragments/u, "--base", "HEAD");
  git("rm", second);
  writeFileSync(path.join(root, "extra.txt"), "extra\n");
  fails(/restore pending fragments/u, "--base", "HEAD");
  assert.ok(first !== second);
});

await test("rejects skip cleanup when a release fragment is pending", (t) => {
  const { git, commit, ok, fails } = fixture(t);
  const skip = ok("--add", "--package", "swarmready", "skip", "Changed", "Tests changed only.");
  ok("--add", "--package", "swarmready", "patch", "Fixed", "Fix release output.");
  commit();
  fails(/Releasable fragments/u, "--consume-skips");
  git("rm", skip);
  fails(/restore pending fragments/u, "--base", "HEAD");
});

await test("accepts a concurrent fragment on an all-skip base", (t) => {
  const { git, commit, ok } = fixture(t);
  git("switch", "-qc", "topic");
  ok("--add", "--package", "swarmready", "patch", "Fixed", "Fix release output.");
  commit();
  git("switch", "main");
  ok("--add", "--package", "swarmready", "skip", "Changed", "Tests changed only.");
  commit();
  git("merge", "--no-ff", "--no-edit", "topic");
  assert.equal(ok("--base", "HEAD^1"), "");
});
