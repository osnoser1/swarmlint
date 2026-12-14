import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCommand } from "./git.ts";

const script = fileURLToPath(new URL("./ratchet.ts", import.meta.url));

await test("ratchets committed fingerprints against the merge base", (t) => {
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
  function check(base: string, cwd = repo) {
    return runCommand(process.execPath, [script, "--base", base, "--rule", "no-debugger"], cwd);
  }

  git(root, "init", "--initial-branch=main", repo);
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

  write("legacy.ts", "debugger;\ndebugger;\ndebugger;\ndebugger;\n");
  write("new file.ts", "debugger;\n");
  renameSync(path.join(repo, "original.ts"), path.join(repo, "renamed.ts"));
  commit("Introduce regressions");
  const regression = check("main");
  assert.equal(regression.status, 1, regression.stderr);
  assert.equal(regression.stdout, "");
  const lines = regression.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 3, regression.stderr);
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
