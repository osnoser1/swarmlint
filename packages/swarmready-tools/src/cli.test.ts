import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { runCommand } from "../../../tools/git.ts";
import { pruneEntry } from "./evidence/prune-entry.ts";
import { gitContext, ToolError } from "./shared/index.ts";
import { toolError } from "./shared/output.ts";
import { codes } from "./tools/evidence.ts";

function cli(...args: string[]) {
  return runCommand(process.execPath, ["cli.ts", ...args], import.meta.dirname);
}

function run(entry: string, ...args: string[]) {
  const result = runCommand(process.execPath, [entry, ...args], import.meta.dirname);
  return [result.status, result.stdout, result.stderr];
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
      command: "swarmready help " + tool.name,
      warnings: [],
      data: tool,
      error: null,
    });
  }
});

void test("failure is one human line or an actionable JSON envelope", () => {
  const human = cli("unknown\n\u001b[31mtool");
  assert.equal(human.status, 2);
  assert.equal(human.stdout, "");
  assert.match(
    human.stderr,
    /^USAGE Unknown tool unknown tool\. List the tools with swarmready schema\.\n$/u,
  );
  const result = cli("evidence", "put", "--json");
  assert.equal(result.status, 2);
  assert.equal(result.stderr, "");
  const { command, error } = JSON.parse(result.stdout) as {
    command: string;
    error: { code: string; nextAction: string };
  };
  assert.equal(command, "swarmready evidence put");
  assert.equal(error.code, "EVIDENCE_USAGE");
  assert.match(error.nextAction, /swarmready help evidence/u);
});

// The closed error codes that docs/evidence-store.md promises.
const contract = readFileSync(join(import.meta.dirname, "../../../docs/evidence-store.md"), "utf8");
const evidenceCodes = new Set(
  Array.from(
    /export type EvidenceErrorCode =([^;]+);/u.exec(contract)?.[1]?.matchAll(/"(\w+)"/gu) ?? [],
    (match) => match[1],
  ),
);

void test("the evidence CLI reports every shared runtime code as a closed evidence code", () => {
  const dir = join(import.meta.dirname, "shared");
  const thrown = new Set(["COMMAND_FAILED"]);
  for (const file of readdirSync(dir).filter((name) => !name.endsWith(".test.ts")))
    for (const match of readFileSync(join(dir, file), "utf8").matchAll(
      /new ToolError\(\s*"(\w+)"/gu,
    ))
      thrown.add(match[1] ?? "");
  assert.ok(thrown.has("LOCK_BUSY") && thrown.has("EVIDENCE_IN_PROGRESS"));
  assert.ok(evidenceCodes.has("EVIDENCE_IO") && evidenceCodes.has("EVIDENCE_LOCK_TIMEOUT"));
  for (const code of thrown) {
    const mapped = toolError(new ToolError(code, "message", "next"), codes);
    assert.ok(evidenceCodes.has(mapped.code), code + " maps to " + mapped.code);
    assert.deepEqual([mapped.message, mapped.nextAction], ["message", "next"]);
  }
  assert.equal(
    toolError(new ToolError("LOCK_BUSY", "m", "n"), codes).code,
    "EVIDENCE_LOCK_TIMEOUT",
  );
  const unexpected = toolError(new TypeError("broken"), codes);
  assert.deepEqual([unexpected.code, unexpected.message], ["EVIDENCE_IO", "broken"]);
  assert.match(unexpected.nextAction, /issues\/new/u);
});

void test("Git metadata resolves the worktree and absolute common directory", () => {
  const context = gitContext(import.meta.dirname);
  assert.match(context.commonDir, /^\//u);
  assert.match(context.head, /^[a-f0-9]{40,64}$/u);
  assert.ok(import.meta.dirname.startsWith(context.topLevel + "/"));
});

void test("aliases run their tool through a dedicated entry or a registered link name", (t) => {
  for (const args of [["--help"], ["--help", "--json"], ["put", "--json"]])
    assert.deepEqual(run("aliases/evidence.ts", ...args), run("cli.ts", "evidence", ...args));
  // Native binaries see the link name; an unregistered suffix is not an alias.
  const dir = mkdtempSync(join(tmpdir(), "alias-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["swarmready-evidence", "swarmready-linux-x64"])
    symlinkSync(join(import.meta.dirname, "cli.ts"), join(dir, name));
  assert.deepEqual(
    run(join(dir, "swarmready-evidence"), "--help", "--json"),
    run("cli.ts", "evidence", "--help", "--json"),
  );
  assert.deepEqual(run(join(dir, "swarmready-linux-x64"), "--help"), run("cli.ts", "--help"));
});

void test("detached maintenance uses the native executable or the package bin", () => {
  assert.deepEqual(pruneEntry("scriptc", "/bin/swarmready"), ["/bin/swarmready"]);
  assert.deepEqual(pruneEntry("node", "/bin/node"), [
    "/bin/node",
    join(import.meta.dirname, "cli.js"),
  ]);
});
