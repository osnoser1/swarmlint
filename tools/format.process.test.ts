import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCommandAsync } from "./git.ts";

await test("format check is silent on success and identifies fixes on failure", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-format-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(
    path.join(cwd, "package.json"),
    await readFile(new URL("../package.json", import.meta.url)),
  );
  await writeFile(
    path.join(cwd, ".oxfmtrc.json"),
    await readFile(new URL("../.oxfmtrc.json", import.meta.url)),
  );
  await symlink(
    new URL("../node_modules", import.meta.url).pathname,
    path.join(cwd, "node_modules"),
  );
  assert.equal((await runCommandAsync("pnpm", ["exec", "oxfmt", "package.json"], cwd)).status, 0);
  const clean = await runCommandAsync("pnpm", ["--silent", "run", "format:check"], cwd);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout, "");
  assert.equal(clean.stderr, "");
  await writeFile(path.join(cwd, "bad.js"), "const x=1;\n");
  const dirty = await runCommandAsync("pnpm", ["--silent", "run", "format:check"], cwd);
  assert.notEqual(dirty.status, 0);
  assert.match(dirty.stdout + dirty.stderr, /bad\.js/u);
  assert.match(dirty.stdout + dirty.stderr, /pnpm format/u);
});
