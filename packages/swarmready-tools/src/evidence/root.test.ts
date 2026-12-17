import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createEvidenceStore, runEvidenceCli } from "./index.ts";

const refusal = "EVIDENCE_ROOT_OUTSIDE_BOUNDARY";

void test("the evidence boundary refuses every outside root before any write", async (t) => {
  const project = mkdtempSync(join(tmpdir(), "evidence-boundary-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const boundary = join(project, "allowed");
  const outside = join(project, "outside");
  const config = join(project, "config.json");
  const home = join(project, "home");
  const fallback = join(
    home,
    process.platform === "darwin" ? "Library/Application Support" : ".local/state",
    "agent-evidence",
  );
  mkdirSync(boundary);
  mkdirSync(outside);
  mkdirSync(home);
  const link = join(boundary, "link");
  symlinkSync(outside, link);

  const configured = join(outside, "config-root");
  const rows = [
    ["environment", join(outside, "env-root"), join(outside, "env-root")],
    ["config", undefined, configured],
    ["HOME fallback", undefined, fallback],
    ["symlinked ancestor", join(link, "missing", "store"), join(outside, "missing", "store")],
    ["parent escape", boundary + "/../outside/escaped", join(outside, "escaped")],
  ] as const;

  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  for (const [name, explicitRoot, refusedRoot] of rows) {
    await t.test(name, async () => {
      process.env = {
        ...env,
        HOME: home,
        XDG_CONFIG_HOME: join(project, "config"),
        AGENT_EVIDENCE_CONFIG: config,
        AGENT_EVIDENCE_ROOT_WITHIN: boundary,
      };
      delete process.env.XDG_STATE_HOME;
      delete process.env.AGENT_EVIDENCE_ROOT;
      if (explicitRoot !== undefined) process.env.AGENT_EVIDENCE_ROOT = explicitRoot;
      writeFileSync(
        config,
        JSON.stringify({
          schemaVersion: 1,
          ...(name === "config" ? { root: configured } : {}),
        }),
        { mode: 0o600 },
      );

      const before = readdirSync(project, { recursive: true, encoding: "utf8" }).sort(
        (left, right) => left.localeCompare(right),
      );
      assert.throws(() => createEvidenceStore(), { code: refusal });
      for (const args of [
        ["list", "--repo", "sample/project"],
        ["prune", "--print-schedule", "cron"],
        ["put", "--repo", "sample/project", "unused.txt", "--producer", "test"],
      ]) {
        const result = await runEvidenceCli(args);
        assert.equal(result.exitCode, 1);
        assert.equal(result.envelope.error?.code, refusal);
        assert.ok(result.envelope.error.message.includes(boundary));
        assert.ok(
          result.envelope.error.message.includes(
            name === "symlinked ancestor" ? explicitRoot : refusedRoot,
          ),
        );
        assert.ok(result.envelope.error.nextAction.includes("AGENT_EVIDENCE_ROOT="));
        assert.ok(result.envelope.error.nextAction.includes(boundary + "/"));
      }
      assert.equal(existsSync(refusedRoot), false);
      assert.deepEqual(
        readdirSync(project, { recursive: true, encoding: "utf8" }).sort((left, right) =>
          left.localeCompare(right),
        ),
        before,
      );
    });
  }

  process.env.AGENT_EVIDENCE_ROOT = join(boundary, "new", "store");
  createEvidenceStore();
  assert.ok(existsSync(process.env.AGENT_EVIDENCE_ROOT));
  delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
  process.env.AGENT_EVIDENCE_ROOT = join(outside, "unbounded");
  createEvidenceStore();
  assert.ok(existsSync(process.env.AGENT_EVIDENCE_ROOT));
});
