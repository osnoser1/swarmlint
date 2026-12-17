import assert from "node:assert/strict";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { resolveStoreRoot } from "../packages/swarmready-tools/src/evidence/root.ts";
import { runCommand } from "./git.ts";

void test("test runs resolve the default evidence root inside the preload's private directory", () => {
  const state = process.env.XDG_STATE_HOME;
  assert.ok(state !== undefined, "XDG_STATE_HOME is unset: run tests through the package scripts");
  const home = dirname(state);
  assert.equal(basename(state), "state");
  assert.ok(basename(home).startsWith("swarmready-test-home-"), home);
  assert.equal(resolve(dirname(home)), resolve(tmpdir()));
  assert.equal(resolveStoreRoot(), join(state, "agent-evidence"));
  assert.notEqual(resolveStoreRoot(), join(homedir(), ".local", "state", "agent-evidence"));
  assert.equal(process.env.XDG_CONFIG_HOME, join(home, "config"));
  assert.equal(process.env.AGENT_EVIDENCE_ROOT, undefined);
  assert.equal(process.env.AGENT_EVIDENCE_CONFIG, undefined);
  const child = runCommand(process.execPath, ["-p", "process.env.XDG_STATE_HOME"], tmpdir());
  assert.equal(child.stdout.trim(), state);
});
