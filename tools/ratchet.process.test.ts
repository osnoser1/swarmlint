import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCommand } from "./git.ts";

const script = fileURLToPath(new URL("./ratchet.ts", import.meta.url));

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ratchet-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  function git(cwd: string, ...args: string[]): string {
    const result = runCommand("git", args, cwd);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function commit(message: string): string {
    git(repo, "add", ".");
    git(
      repo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=noreply@example.invalid",
      "commit",
      "-m",
      message,
    );
    return git(repo, "rev-parse", "HEAD");
  }
  function write(file: string, text: string): void {
    writeFileSync(path.join(repo, file), text);
  }
  function check(base: string, cwd = repo, rule = "no-debugger") {
    return runCommand(process.execPath, [script, "--base", base, "--rule", rule], cwd);
  }

  git(root, "init", "--initial-branch=main", repo);
  return { root, repo, git, commit, write, check };
}

await test("ratchets committed fingerprints against the merge base", (t) => {
  const { root, repo, git, commit, write, check } = fixture(t);
  write("legacy.ts", "debugger;\ndebugger;\n");
  write("untouched.ts", "debugger;\n");
  write("original.ts", "debugger;\n");
  const fork = commit("Existing debt");
  write("legacy.ts", "export {};\n");
  commit("Target branch improves independently");
  git(repo, "switch", "-c", "topic", fork);
  write("legacy.ts", "debugger;\n");
  commit("Reduce debt on the topic branch");
  assert.deepEqual(check("main"), { status: 0, stdout: "", stderr: "" });

  write("legacy.ts", "debugger;\n".repeat(10));
  write("untracked.ts", "debugger;\n");
  assert.deepEqual(check("main"), { status: 0, stdout: "", stderr: "" });
  rmSync(path.join(repo, "untracked.ts"));

  write("legacy.ts", "debugger;\ndebugger;\ndebugger;\ndebugger;\n");
  write("new file.ts", "debugger;\n");
  renameSync(path.join(repo, "original.ts"), path.join(repo, "renamed.ts"));
  commit("Introduce regressions");
  const regression = check("main");
  assert.equal(regression.status, 1, regression.stderr);
  assert.equal(regression.stdout, "");
  const lines = regression.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 4, regression.stderr);
  assert.match(lines.shift() ?? "", /^original\.ts: .*Removed path had 1 base finding/u);
  assert.match(lines[0] ?? "", /^legacy\.ts:3: .*2 added .*Remove the debugger statement/u);
  assert.match(lines[1] ?? "", /^new file\.ts:1: .*1 added/u);
  assert.match(lines[2] ?? "", /^renamed\.ts:1: .*1 added/u);

  const missing = check("missing-ref");
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Fetch the requested --base ref/u);

  const shallow = path.join(root, "shallow");
  git(root, "clone", "--depth=1", pathToFileURL(repo).href, shallow);
  const incomplete = check("main", shallow);
  assert.equal(incomplete.status, 2);
  assert.match(incomplete.stderr, /git fetch --unshallow/u);
});

await test("rejects unknown or inactive rules before scanning", (t) => {
  const { repo, commit, write, check } = fixture(t);
  write("clean.ts", "export {};\n");
  commit("Initial source");
  for (const rule of [
    "no-such-rule",
    "no-debuger",
    "import/no-commonjs",
    "typescript/no-unsafe-assignment",
    "all",
  ]) {
    const invalid = check("HEAD", repo, rule);
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.equal(invalid.stderr.trimEnd().split("\n").length, 1);
    assert.ok(invalid.stderr.includes(rule), invalid.stderr);
    assert.match(invalid.stderr, /oxlint --rules/u);
  }
  assert.deepEqual(check("HEAD", repo, "eslint/no-console"), { status: 0, stdout: "", stderr: "" });
});

await test("accepts a native rule without Oxlint agent environment variables", (t) => {
  const { root, repo, commit, write } = fixture(t);
  write("clean.ts", "export {};\n");
  const base = commit("Initial source");
  write("clean.ts", "export const value = 1;\n");
  commit("Change clean source");

  const result = spawnSync(process.execPath, [script, "--base", base, "--rule", "no-debugger"], {
    cwd: repo,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], HOME: root },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

await test("identifies each file unscannable at the base or HEAD", (t) => {
  const { commit, write, check } = fixture(t);
  write("base syntax.ts", "const = ;\n");
  write("both.ts", "const = ;\n");
  const broken = commit("Invalid sources at the comparison base");
  write("base syntax.ts", "export {};\n");
  write("head syntax.ts", "const = ;\n");
  write("both.ts", "const = 1;\n");
  commit("Invalid sources at HEAD");
  const scan = check(broken);
  assert.equal(scan.status, 2, scan.stderr);
  assert.equal(scan.stderr.trimEnd().split("\n").length, 3);
  assert.match(scan.stderr, /^base syntax\.ts: .*merge base.*Fix its syntax/mu);
  assert.match(scan.stderr, /^both\.ts: .*merge base and HEAD.*Fix its syntax/mu);
  assert.match(scan.stderr, /^head syntax\.ts: .*at HEAD.*Fix its syntax/mu);
});

await test("ratchets suppressions and reports deletion of paths with debt", (t) => {
  const { repo, commit, write, check } = fixture(t);
  write("legacy.ts", "debugger;\ndebugger;\n");
  write("untouched.ts", "debugger;\n");
  const fork = commit("Existing debt");
  write("legacy.ts", "// oxlint-disable-next-line no-debugger -- fixture\ndebugger;\n");
  write("batch.ts", "/* eslint-disable */\ndebugger;\n");
  write("string.ts", 'export const sample = "// oxlint-disable no-debugger";\n');
  write("other.ts", "// oxlint-disable-next-line no-console\nexport {};\n");
  const suppressions = commit("Try to hide diagnostics with new directives");
  const suppressed = check(fork);
  assert.equal(suppressed.status, 1, suppressed.stderr);
  assert.equal(suppressed.stderr.trimEnd().split("\n").length, 2);
  assert.match(suppressed.stderr, /^batch\.ts:1: .*Remove the disable directive/mu);
  assert.match(suppressed.stderr, /^legacy\.ts:1: .*Remove the disable directive/mu);
  write("legacy.ts", "\n// oxlint-disable-next-line eslint/no-debugger\ndebugger;\n");
  commit("Move an existing suppression");
  assert.deepEqual(check(suppressions), { status: 0, stdout: "", stderr: "" });

  rmSync(path.join(repo, "untouched.ts"));
  commit("Delete a debt-bearing path");
  const deletion = check("HEAD^");
  assert.equal(deletion.status, 0, deletion.stderr);
  assert.match(deletion.stderr, /^untouched\.ts: .*Removed path had 1 base finding/u);
});

await test("ratchets an oversized file by line count", (t) => {
  const { repo, commit, write, check } = fixture(t);
  write("long.ts", "void 0;\n".repeat(350));
  const base = commit("Oversized file");
  write("long.ts", "void 0;\n".repeat(340));
  const improved = commit("Shrink the file by ten lines");
  assert.deepEqual(check(base, repo, "max-lines"), { status: 0, stdout: "", stderr: "" });

  write("long.ts", "void 0;\n".repeat(341));
  commit("Regrow the file");
  const regression = check(improved, repo, "max-lines");
  assert.equal(regression.status, 1, regression.stderr);
  assert.match(regression.stderr, /^long\.ts:341: .*Shorten the file to at most 340 lines/u);
});
