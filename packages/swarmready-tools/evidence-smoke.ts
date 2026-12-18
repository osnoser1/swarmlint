import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { runCommand } from "../../tools/git.ts";
import { assertInside } from "../../tools/path-identity.ts";
import type { CommittedRun, ImportReport, ImportStatus } from "./src/evidence/index.ts";

// Each call runs one evidence command with storeEnv and asserts the JSON envelope.
function checker(bin: string, project: string, evidenceEnv: string[]) {
  return function check<T = Record<string, unknown>>(
    command: string,
    args: string[],
    status = 0,
    alias = false,
    storeEnv = evidenceEnv,
    cwd = project,
  ) {
    const result = runCommand(
      "env",
      [
        ...storeEnv,
        "AGENT_EVIDENCE_ROOT_WITHIN=" + project,
        "AGENT_EVIDENCE_NO_BACKGROUND_PRUNE=1",
        ...(alias ? [bin + "-evidence"] : [bin, "evidence"]),
        command,
        ...args,
        "--json",
      ],
      cwd,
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
      data: null | T;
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
  };
}
type Check = ReturnType<typeof checker>;

function checkCron(check: Check, project: string, storeEnv: string[]) {
  const cron = check<string>("prune", ["--print-schedule", "cron"], 0, false, storeEnv).data;
  assert.ok(typeof cron === "string" && cron.startsWith("17 * * * * AGENT_EVIDENCE_ROOT="));
  assert.ok(!cron.includes("%"));
  const scheduled = runCommand(
    "env",
    [
      "-i",
      "PATH=/usr/bin:/bin",
      "HOME=" + join(project, "scheduler-home"),
      "XDG_CONFIG_HOME=" + join(project, "scheduler-config"),
      "XDG_STATE_HOME=" + join(project, "scheduler-state"),
      "AGENT_EVIDENCE_ROOT_WITHIN=" + project,
      "sh",
      "-c",
      cron.slice("17 * * * * ".length),
    ],
    dirname(project),
  );
  assert.equal(scheduled.status, 0, scheduled.stdout + scheduled.stderr);
  assert.match(scheduled.stdout, /sample\/project, applied/u);
}

// Only the state directory varies here. Keep the fixture config and a private
// XDG_CONFIG_HOME so a caller's config can never redirect this put. The
// project must contain result.txt. Returns the store environment it used.
export function evidenceSmokeXdg(bin: string, project: string, config: string): string[] {
  const check = checker(bin, project, []);
  const state = join(project, "xdg-state");
  const xdgEnv = [
    "-u",
    "AGENT_EVIDENCE_ROOT",
    "AGENT_EVIDENCE_CONFIG=" + config,
    "XDG_CONFIG_HOME=" + join(project, "xdg-config"),
    "XDG_STATE_HOME=" + state,
  ];
  const put = check<CommittedRun>(
    "put",
    ["--repo", "sample/project", "result.txt", "--producer", "test"],
    0,
    false,
    xdgEnv,
  );
  assert.ok(put.data);
  assertInside(put.data.directory, join(state, "agent-evidence"));
  return xdgEnv;
}

export function evidenceSmoke(bin: string, project: string): void {
  const root = join(project, "evidence with % & '");
  const config = join(project, "config", "config.json");
  mkdirSync(dirname(config), { mode: 0o700 });
  const evidenceEnv = [
    "AGENT_EVIDENCE_ROOT=" + root,
    "AGENT_EVIDENCE_CONFIG=" + config,
    "XDG_CONFIG_HOME=" + join(project, "config"),
    "XDG_STATE_HOME=" + join(project, "state"),
  ];
  writeFileSync(
    config,
    JSON.stringify({ schemaVersion: 1, sensitivity: { blockedPathGlobs: ["blocked.txt"] } }),
    { mode: 0o600 },
  );
  const scope = ["--repo", "sample/project"];
  const check = checker(bin, project, evidenceEnv);
  const file = "result.txt";
  writeFileSync(join(project, file), "verified");
  writeFileSync(join(project, ".env"), "fixture");
  assert.equal(
    check("put", [...scope, ".env", "--producer", "test"], 1).error?.code,
    "EVIDENCE_RESTRICTED",
  );
  const secrets = join(project, ".secrets");
  mkdirSync(secrets);
  writeFileSync(join(secrets, file), "fixture");
  const sourceRefusal = check("put", [...scope, "--base", secrets, file, "--producer", "test"], 1);
  assert.equal(sourceRefusal.error?.code, "EVIDENCE_RESTRICTED");
  assert.equal(
    sourceRefusal.error.nextAction,
    "Drop the file from the submission or keep it ephemeral in the worktree.",
  );
  writeFileSync(join(project, "blocked.txt"), "fixture");
  assert.equal(
    check("put", [...scope, "blocked.txt", "--producer", "test"], 1).error?.code,
    "EVIDENCE_RESTRICTED",
  );
  const subdir = join(project, "base");
  mkdirSync(subdir);
  for (const [path, base] of [
    ["missing.txt", project],
    ["missing-parent/result.txt", project],
  ] as const) {
    const missing = check("put", [...scope, path, "--base", base, "--producer", "test"], 1);
    assert.equal(missing.error?.code, "EVIDENCE_INVALID_INPUT");
    assert.equal(
      missing.error.nextAction,
      "Pass existing regular files inside " + resolve(base) + ".",
    );
  }
  const outside = check(
    "put",
    [...scope, join(project, file), "--base", subdir, "--producer", "test"],
    1,
  );
  assert.equal(outside.error?.code, "EVIDENCE_INVALID_INPUT");
  assert.match(outside.error.nextAction, /or set --base to a directory that contains them/u);
  const approval = check(
    "put",
    [...scope, ".env", file, "--producer", "test", "--allow-sensitive", "--reason", "test"],
    2,
  );
  assert.match(
    approval.error?.nextAction ?? "",
    /--reason.*citing the owner's explicit approval for that file/u,
  );

  function unreadable(path: string) {
    const result = check("put", [...scope, path, "--producer", "test"], 1);
    assert.equal(result.error?.code, "EVIDENCE_INVALID_INPUT");
    assert.match(result.error.message, /^Unreadable input /u);
  }
  unreadable("x".repeat(256));
  if (process.getuid?.() !== 0) {
    const locked = join(project, "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, file), "fixture");
    chmodSync(locked, 0o000);
    try {
      unreadable("locked");
      unreadable("locked/" + file);
    } finally {
      chmodSync(locked, 0o700);
    }
  }
  assert.match(
    check("put", [...scope, file, "--max-bytes", "1", "--producer", "test"], 1).error?.nextAction ??
      "",
    /--max-bytes/u,
  );
  assert.match(
    check("list", ["--worktree", join(project, "missing")], 2).error?.nextAction ?? "",
    /--repo/u,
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
  assert.match(
    check("unpin", [...scope, pinId], 1).error?.nextAction ?? "",
    /swarmready evidence verify/u,
  );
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
  checkCron(check, project, evidenceEnv);
  checkCron(check, project, evidenceSmokeXdg(bin, project, config));
  assert.match(
    check<string>("prune", ["--print-schedule", "systemd"]).data ?? "",
    /Environment="AGENT_EVIDENCE_ROOT=.*evidence with %% & '/u,
  );
  assert.match(
    check<string>("prune", ["--print-schedule", "launchd"]).data ?? "",
    /<key>EnvironmentVariables<\/key><dict><key>AGENT_EVIDENCE_ROOT<\/key><string>.*evidence with % &amp; '/u,
  );
  assert.match(
    check<string>("init", ["--print-agents-md"]).data ?? "",
    /node_modules\/@swarm-ax\/swarmready-tools\/skills\/agent-evidence\/SKILL\.md/u,
  );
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

  const checkout = join(project, "checkout");
  const nestedDir = join(checkout, "pkg");
  mkdirSync(nestedDir, { recursive: true });
  for (const args of [
    ["init", "-q", "-b", "main"],
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-q",
      "--no-gpg-sign",
      "--allow-empty",
      "-m",
      "Initial commit",
    ],
  ]) {
    const git = runCommand("git", args, checkout);
    assert.equal(git.status, 0, git.stderr);
  }
  writeFileSync(join(checkout, file), "root decoy");
  writeFileSync(join(nestedDir, file), "subdirectory result");
  const nested = check<CommittedRun>(
    "put",
    [file, "--producer", "test"],
    0,
    false,
    evidenceEnv,
    nestedDir,
  ).data;
  assert.ok(nested);
  const storedPath = "pkg/" + file;
  assert.deepEqual(
    nested.manifest.files.map(({ path }) => path),
    [storedPath],
  );
  assert.equal(
    readFileSync(join(nested.directory, "files", storedPath), "utf8"),
    "subdirectory result",
  );

  // Import plans first, writes only with --apply, and repeats as a no-op.
  const legacy = join(project, "legacy");
  mkdirSync(join(legacy, "run"), { recursive: true });
  writeFileSync(join(legacy, "run", file), "legacy result");
  const entries = join(project, "entries.json");
  const createdAt = "2020-01-01T00:00:00.000Z";
  writeFileSync(
    entries,
    JSON.stringify([
      {
        sourceDigest: "a".repeat(64),
        createdAt,
        producer: "legacy",
        base: "run",
        files: [file],
        links: [{ path: "linked.txt", target: file }],
      },
      {
        sourceDigest: "b".repeat(64),
        createdAt,
        producer: "legacy",
        links: [{ path: "x", target: "/" }],
      },
      // Malformed entries are rejected one by one, never cast to a shape.
      null,
      { sourceDigest: 5, links: "x" },
    ]),
  );
  // A repo of its own: the shared one holds a damaged run, so prune there removes nothing.
  const owned = ["--repo", "sample/imports"];
  const imports = [...owned, "--root", legacy, "--entries", entries];
  const plan = check<ImportReport>("import", imports).data;
  assert.deepEqual(
    plan?.entries.map(({ action, prunable }) => [action, prunable]),
    [
      ["import", true],
      ["reject", undefined],
      ["reject", undefined],
      ["reject", undefined],
    ],
  );
  const applied = check<ImportReport>("import", [...imports, "--apply"]).data;
  assert.ok(applied);
  assert.equal(applied.changes, 1);
  const runId = applied.entries[0]?.runId ?? "";
  assert.ok(runId.startsWith("20200101T000000Z-"));
  assert.equal(check("verify", [...owned, runId]).data?.valid, true);
  assert.deepEqual(
    check<ImportReport>("import", [...imports, "--apply"]).data?.entries.map(
      ({ action, runId: id, present }) => [action, id, present],
    ),
    [
      ["skip-duplicate", runId, true],
      ["reject", undefined, undefined],
      ["reject", undefined, undefined],
      ["reject", undefined, undefined],
    ],
  );
  // The 2020 run is past retention. Once pruned, the durable index keeps it skipped.
  assert.equal(check("prune", [...owned, "--apply", "--offline"]).data?.removedRuns, 1);
  assert.deepEqual(
    check<ImportReport>("import", [...imports, "--apply"]).data?.entries.map(
      ({ action }) => action,
    ),
    ["skip-pruned", "reject", "reject", "reject"],
  );
  const sources = check<ImportStatus[]>("list", [
    ...owned,
    "--source-digest",
    "a".repeat(64) + "," + "b".repeat(64),
  ]).data;
  assert.ok(sources);
  assert.deepEqual(
    sources.map(({ runId: id, present }) => [id, present]),
    [
      [runId, false],
      [null, false],
    ],
  );
  assert.equal(typeof sources[0]?.prunedAt, "string");
}
