import assert from "node:assert/strict";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { test } from "node:test";

import { resolveStoreRoot } from "../packages/swarmready-tools/src/evidence/root.ts";
import { runCommand } from "./git.ts";

void test("test runs resolve the default evidence root outside the host store", () => {
  const root = resolveStoreRoot();
  assert.ok(root.startsWith(tmpdir() + sep), root);
  assert.ok(!root.startsWith(join(homedir(), ".local", "state") + sep), root);
  assert.equal(process.env.AGENT_EVIDENCE_ROOT, undefined);
  assert.equal(process.env.AGENT_EVIDENCE_CONFIG, undefined);
  const child = runCommand(process.execPath, ["-p", "process.env.XDG_STATE_HOME"], tmpdir());
  assert.equal(child.stdout.trim(), process.env.XDG_STATE_HOME);
});
