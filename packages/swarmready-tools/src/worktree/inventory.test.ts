import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { gateFiles } from "./gates.generated.ts";
import { checkIndex } from "./inventory.ts";

function gateDir(t: { after(fn: () => void): void }, files: readonly string[]) {
  const dir = mkdtempSync(join(tmpdir(), "gates-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of files) writeFileSync(join(dir, file), "");
  return dir;
}

void test("the native build never reads the source gate index", (t) => {
  const missing = join(gateDir(t, []), "missing");
  assert.doesNotThrow(() => checkIndex("scriptc", missing));
  assert.doesNotThrow(() => checkIndex("scriptc", gateDir(t, [...gateFiles, "extra.ts"])));
});

void test("a source run still checks the gate index", (t) => {
  assert.doesNotThrow(() => checkIndex("node", gateDir(t, gateFiles)));
  assert.throws(() => checkIndex("node", gateDir(t, [...gateFiles, "extra.ts"])), {
    code: "WORKTREE_GATE_INDEX",
  });
  assert.throws(() => checkIndex("node", join(gateDir(t, []), "missing")), { code: "ENOENT" });
});
