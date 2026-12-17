import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

void test("a cleared environment requires an explicit home or evidence root", (t) => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "evidence-fresh-env-")));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const home = join(project, "simulated-home");
  const boundary = join(project, "boundary");
  mkdirSync(home);
  mkdirSync(boundary);
  const cli = fileURLToPath(new URL("../packages/swarmready-tools/src/cli.ts", import.meta.url));
  const args = [process.execPath, cli, "evidence", "list", "--repo", "sample/project", "--json"];
  // Deliberately omit the boundary to exercise the bare environment and the simulated HOME.
  const probe = (...assignments: string[]) =>
    runCommand("env", ["-i", ...assignments, ...args], project);
  const bare = probe();
  assert.equal(bare.status, 2, bare.stdout + bare.stderr);
  assert.match(bare.stdout, /"code":"EVIDENCE_CONFIG"/u);
  assert.match(
    bare.stdout,
    /Cannot resolve the default evidence root without HOME or XDG_STATE_HOME/u,
  );
  assert.deepEqual(
    readdirSync(project, { recursive: true, encoding: "utf8" }).sort((left, right) =>
      left.localeCompare(right),
    ),
    ["boundary", "simulated-home"],
  );

  const guarded = probe("HOME=" + home, "AGENT_EVIDENCE_ROOT_WITHIN=" + boundary);
  assert.equal(guarded.status, 1, guarded.stdout + guarded.stderr);
  assert.match(guarded.stdout, /"code":"EVIDENCE_ROOT_OUTSIDE_BOUNDARY"/u);
  assert.deepEqual(readdirSync(home), []);

  const unbounded = probe("HOME=" + home);
  assert.equal(unbounded.status, 0, unbounded.stdout + unbounded.stderr);
  const state = process.platform === "darwin" ? "Library/Application Support" : ".local/state";
  assert.ok(readdirSync(join(home, state)).includes("agent-evidence"));
});
