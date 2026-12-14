import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { checkPolicyCatalog } from "./policy.ts";

void test("policy repair files require matching catalog entries", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "policy-catalog-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "packages/swarmready/src/policy/example"), { recursive: true });
  await mkdir(path.join(root, "rules/example"), { recursive: true });
  await writeFile(path.join(root, "packages/swarmready/src/policy/example/missing.txt"), "repair");
  assert.match((await checkPolicyCatalog(root)).join("\n"), /rules\/example\/missing\.md/u);
  await writeFile(path.join(root, "rules/example/missing.md"), "catalog");
  assert.deepEqual(await checkPolicyCatalog(root), []);
});
