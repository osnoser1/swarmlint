import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

await test("documented files run the ratchet in a fresh repository", (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "ratchet-copy-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const result = runCommand("git", args, repo);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (file: string, text: string) => writeFileSync(path.join(repo, file), text);
  const commit = (message: string) => {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=noreply@example.invalid",
      "commit",
      "-m",
      message,
    );
    return git("rev-parse", "HEAD");
  };
  git("init", "--initial-branch=main");
  const source = fileURLToPath(new URL("..", import.meta.url));
  const docs = readFileSync(path.join(source, "rules/process/git-base-ratchet.md"), "utf8");
  const list = /<!-- ratchet-copy-files -->\n\s*```text\n([\s\S]*?)\n```/u.exec(docs)?.[1];
  assert.ok(
    list !== undefined && list !== "",
    "Document the files in the ratchet-copy-files block",
  );
  for (const file of list.split("\n")) {
    assert.match(file, /^(?:tools|packages)\/[\w/.-]+\.ts$/u);
    const destination = path.join(repo, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(path.join(source, file), destination);
  }
  symlinkSync(path.join(source, "node_modules"), path.join(repo, "node_modules"), "dir");
  write("sample.ts", "export {};\n");
  const base = commit("Initial source");
  write("sample.ts", "export const value = 1;\n");
  commit("Change source");
  const result = runCommand(
    process.execPath,
    [path.join(repo, "tools/ratchet.ts"), "--base", base, "--rule", "no-debugger"],
    repo,
  );
  assert.deepEqual(result, { status: 0, stdout: "", stderr: "" });
});
