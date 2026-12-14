import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCommand } from "../git.ts";
import { checkDocs } from "../lint-checks/docs-links.ts";

void test("scans a Git checkout for incoming links after a heading edit or rename", (context) => {
  const root = mkdtempSync(path.join(tmpdir(), "swarmready-docs-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, text: string): void => writeFileSync(path.join(root, file), text);
  assert.equal(runCommand("git", ["init", "--quiet"], root).status, 0);
  write("README.md", "[Guide](guide.md#original)\n\nRun `pnpm check`.\n");
  write("guide.md", "# Original\n");
  write("package.json", '{"scripts":{"check":"node tools/check.ts"}}');
  assert.equal(runCommand("git", ["add", "."], root).status, 0);
  assert.deepEqual(checkDocs(root), []);

  write("guide.md", "<h2>Original</h2>\n");
  assert.deepEqual(checkDocs(root), []);

  write("guide.md", "# &AElig; text\n");
  assert.deepEqual(checkDocs(root), []);

  write("guide.md", "# Updated\n");
  assert.deepEqual(checkDocs(root), [
    'README.md:1: swarmready-lint(docs-links): "guide.md#original". Use an existing anchor in guide.md, such as #updated.',
  ]);

  renameSync(path.join(root, "guide.md"), path.join(root, "renamed.md"));
  write("package.json", "{}");
  assert.deepEqual(checkDocs(root), [
    'README.md:1: swarmready-lint(docs-links): "guide.md#original". Update the link to an existing repository path.',
    'README.md:3: swarmready-lint(docs-links): "pnpm check". Define the script in package.json or use pnpm exec <bin>.',
  ]);
});
