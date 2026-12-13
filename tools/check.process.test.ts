import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

await test("CLI resolves the repository root from its own location", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./check.ts", import.meta.url));
  const result = spawnSync(process.execPath, [cli], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /all checks passed/u);
});
