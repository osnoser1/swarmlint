import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

const script = fileURLToPath(new URL("package-assets.ts", import.meta.url));

await test("package-assets reports invalid rules as one line per failure without a stack trace", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "swarmready-package-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await mkdir(path.join(root, "rules", "broken"), { recursive: true });
  await writeFile(
    path.join(root, "rules", "broken", "missing-frontmatter.md"),
    "# No frontmatter\n",
  );

  const result = runCommand(process.execPath, [script, "--root", root], root);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stdout, "");

  const lines = result.stderr.trim().split("\n");
  assert.equal(lines.length, 1, result.stderr);
  const [line] = lines;
  assert.ok(line !== undefined);
  assert.match(line, /^rules\/broken\/missing-frontmatter\.md:1:/u);
  assert.match(line, /pnpm check/u);
  assert.doesNotMatch(result.stderr, /^\s+at /mu);
});
