import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

await test("allows renaming an unused variable but rejects an additional one", (t) => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "ratchet-identifiers-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const result = runCommand("git", args, repo);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=noreply@example.invalid",
      "commit",
      "-m",
      "Fixture",
    );
  };
  const write = (source: string) => writeFileSync(path.join(repo, "legacy.ts"), source);
  git("init", "--initial-branch=main");
  write("const oldName = 1;\n");
  commit();
  const base = git("rev-parse", "HEAD");
  const check = () =>
    runCommand(
      process.execPath,
      [
        fileURLToPath(new URL("./ratchet.ts", import.meta.url)),
        "--base",
        base,
        "--rule",
        "no-unused-vars",
      ],
      repo,
    );
  write("const newName = 1;\n");
  commit();
  assert.deepEqual(check(), { status: 0, stdout: "", stderr: "" });
  write("const newName = 1;\nconst another = 2;\n");
  commit();
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /1 added .*no-unused-vars/u);
});
