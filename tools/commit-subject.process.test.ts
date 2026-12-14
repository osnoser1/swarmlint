import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

const cli = fileURLToPath(new URL("./commit-subject.ts", import.meta.url));

function git(cwd: string, ...args: string[]): void {
  const result = runCommand("git", args, cwd);
  assert.equal(result.status, 0, result.stderr);
}

await test("range mode validates only introduced commits and catches merges by ancestry", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-subject-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-b", "base");
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", ["fixture", "example.org"].join("@"));
  git(cwd, "commit", "--allow-empty", "-m", "Legacy base subject");
  git(cwd, "switch", "-c", "feature");
  git(cwd, "commit", "--allow-empty", "-m", "fix(core)!: preserve the change");
  const valid = runCommand(process.execPath, [cli, "--commit-range", "base..HEAD"], cwd);
  assert.deepEqual(valid, { status: 0, stdout: "", stderr: "" });
  git(cwd, "commit", "--allow-empty", "-m", "fixup! fix(core)!: preserve the change");
  git(cwd, "switch", "base");
  git(cwd, "commit", "--allow-empty", "-m", "Another legacy base subject");
  git(cwd, "switch", "feature");
  git(cwd, "merge", "base", "-m", "fix: disguise the merge");
  const invalid = runCommand(process.execPath, [cli, "--commit-range", "base..HEAD"], cwd);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /git rebase -i --autosquash/u);
  assert.match(invalid.stderr, /without the merge commit/u);
  assert.equal(invalid.stderr.trim().split("\n").length, 2);
});

await test("message mode supports stripped comments, scissors, and generated revert subjects", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-message-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init");
  git(cwd, "config", "core.commentChar", ";");
  git(cwd, "config", "commit.cleanup", "strip");
  const message = path.join(cwd, "message");
  await writeFile(message, '; comment\n\nRevert "fix: preserve the change"\n');
  assert.deepEqual(runCommand(process.execPath, [cli, "--message", message], cwd), {
    status: 0,
    stdout: "",
    stderr: "",
  });
  git(cwd, "config", "commit.cleanup", "scissors");
  await writeFile(message, "; ------------------------ >8 ------------------------\nfix: hidden\n");
  const invalid = runCommand(process.execPath, [cli, "--message", message], cwd);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /describe the change/u);
});
