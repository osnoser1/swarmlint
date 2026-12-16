import assert from "node:assert/strict";
import { test } from "node:test";

import { runCommand } from "../../../tools/git.ts";
import { gitContext } from "./shared/index.ts";

function cli(...args: string[]) {
  return runCommand(process.execPath, ["cli.ts", ...args], import.meta.dirname);
}

void test("tool help and compact schema agree", () => {
  const schema = cli("schema");
  assert.equal(schema.status, 0, schema.stderr);
  const { tools } = JSON.parse(schema.stdout) as { tools: { name: string }[] };
  assert.ok(tools.length > 0);
  for (const tool of tools) {
    assert.ok(Buffer.byteLength(JSON.stringify(tool)) < 1024);
    const help = cli("help", tool.name, "--json");
    assert.equal(help.status, 0, help.stderr);
    assert.deepEqual(JSON.parse(help.stdout), {
      schema: 1,
      ok: true,
      command: "help",
      warnings: [],
      data: tool,
      error: null,
    });
  }
});

void test("failure is one human line or an actionable JSON envelope", () => {
  const human = cli("unknown\n\u001b[31mtool");
  assert.equal(human.status, 1);
  assert.equal(human.stdout, "");
  assert.match(
    human.stderr,
    /^UNKNOWN_TOOL Unknown tool unknown tool\. Run swarmready schema\.\n$/u,
  );
  const result = cli("evidence", "put", "--json");
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  const { error } = JSON.parse(result.stdout) as { error: { code: string; nextAction: string } };
  assert.equal(error.code, "EVIDENCE_NOT_IMPLEMENTED");
  assert.match(error.nextAction, /issues\/401/u);
});

void test("Git metadata resolves the worktree and absolute common directory", () => {
  const context = gitContext(import.meta.dirname);
  assert.match(context.commonDir, /^\//u);
  assert.match(context.head, /^[a-f0-9]{40,64}$/u);
  assert.ok(import.meta.dirname.startsWith(context.topLevel + "/"));
});
