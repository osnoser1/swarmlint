import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCommand } from "../../tools/git.ts";

export function evidenceSmoke(bin: string, project: string): void {
  const scope = ["--repo", "sample/project"];
  function check(command: string, args: string[], status = 0, alias = false) {
    const result = runCommand(
      "env",
      [
        "AGENT_EVIDENCE_ROOT=" + join(project, "evidence"),
        "AGENT_EVIDENCE_CONFIG=" + join(project, "config.json"),
        ...(alias ? [bin + "-evidence"] : [bin, "evidence"]),
        command,
        ...args,
        "--json",
      ],
      project,
    );
    assert.equal(result.status, status, command + " " + result.stdout + result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.trimEnd().split("\n").length, 1);
    const output = JSON.parse(result.stdout) as {
      schema: number;
      ok: boolean;
      command: string;
      warnings: unknown[];
      error: null | { code: string; message: string; nextAction: string };
      data: null | Record<string, unknown>;
    };
    assert.deepEqual(Object.keys(output).sort(), [
      "command",
      "data",
      "error",
      "ok",
      "schema",
      "warnings",
    ]);
    assert.equal(output.schema, 1);
    assert.equal(output.ok, status === 0);
    assert.equal(output.command, "swarmready evidence " + command);
    assert.ok(Array.isArray(output.warnings));
    if (status === 0) assert.equal(output.error, null);
    else {
      assert.ok(output.error !== null && output.error.message && output.error.nextAction);
      if (status === 2) assert.equal(output.error.code, "EVIDENCE_USAGE");
    }
    return output;
  }
  const file = "result.txt";
  writeFileSync(join(project, file), "verified");
  writeFileSync(join(project, ".env"), "fixture");
  assert.equal(
    check("put", [...scope, ".env", "--producer", "test"], 1).error?.code,
    "EVIDENCE_RESTRICTED",
  );
  const put = check(
    "put",
    [
      ...scope,
      file,
      "--producer",
      "test",
      "--extensions",
      '{"count":2}',
      "--agent-run-id",
      "run-1",
    ],
    0,
    true,
  );
  const id = put.data?.runId;
  const directory = put.data?.directory;
  assert.ok(typeof id === "string" && typeof directory === "string");
  assert.ok(put.data);
  assert.deepEqual((put.data.manifest as { extensions: unknown }).extensions, { count: 2 });
  assert.deepEqual(
    check("link", [...scope, "--cr", "pr-42", "--state", "open", "--run", id]).data?.linkedRunIds,
    [id],
  );
  const list = check("list", [
    ...scope,
    "--cr",
    "pr-42",
    "--since",
    "1h",
    "--agent-run-id",
    "run-1",
  ]);
  assert.ok(list.data);
  assert.equal((list.data.runs as { runId: string }[])[0]?.runId, id);
  assert.equal(list.data.nextCursor, null);
  check("list", [...scope, "--limit", "501"], 2);
  check("list", [...scope, "--since", "0h"], 2);
  assert.equal(check("verify", [...scope, id]).data?.valid, true);
  assert.equal(check("extract", [...scope, id, "copy"]).data, null);
  assert.equal(readFileSync(join(project, "copy", file), "utf8"), "verified");
  const pin = check("pin", [...scope, id, "--ref", "pr-42", "--reason", "review", "--no-expiry"]);
  const pinId = pin.data?.pinId;
  assert.ok(typeof pinId === "string");
  assert.equal(check("unpin", [...scope, pinId]).data?.pinId, pinId);
  assert.equal(check("size", [...scope, "--refresh", "--by-producer"]).data?.runs, 1);
  assert.ok(Array.isArray(check("metrics", ["--all"]).data?.samples));
  const failure = check("prune", [...scope, "--resolver-cmd", '["false"]']);
  assert.equal(failure.data?.hasMore, true);
  assert.equal((failure.warnings[0] as { code: string }).code, "EVIDENCE_RESOLVER_FAILED");
  check("prune", ["--all", "--resolver-cmd", "echo state"], 2);
  check("prune", ["--all", ...scope], 2);
  for (const command of ["prune", "reconcile"]) {
    assert.equal(check(command, scope).data?.applied, false);
    const host = check(command, ["--all", "--apply"]);
    assert.ok(host.data);
    assert.equal((host.data.repos as { applied: boolean }[])[0]?.applied, true);
  }
  for (const kind of ["cron", "systemd", "launchd"])
    assert.match(JSON.stringify(check("prune", ["--print-schedule", kind]).data), /prune/u);
  assert.match(JSON.stringify(check("init", ["--print-agents-md"]).data), /agent-evidence/u);
  assert.ok(Array.isArray(check("schema", []).data?.commands));
  check("put", [...scope, file, "--producer", "test"]);
  const cursor = check("list", [...scope, "--limit", "1"]).data?.nextCursor;
  assert.equal(typeof cursor, "string");
  const page = check("list", [...scope, "--cursor", String(cursor)]);
  assert.ok(page.data);
  assert.equal((page.data.runs as { runId: string }[])[0]?.runId, id);
  assert.equal(page.data.nextCursor, null);
  rmSync(join(directory, "files", file));
  const invalid = check("verify", [...scope, id], 1);
  assert.equal(invalid.error?.code, "EVIDENCE_INVALID_RUN");
  assert.equal(invalid.data?.valid, false);
}
