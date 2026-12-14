import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(
  new URL("../packages/swarmready/src/agent-guard/cli.ts", import.meta.url),
);

function payload(command: string, toolName = "Bash"): string {
  return JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: { command },
  });
}

function run(input: string, pollOverride = "") {
  const result = spawnSync(process.execPath, [cli], {
    encoding: "utf8",
    input,
    env: { ...process.env, SWARMREADY_GITHUB_POLL: pollOverride },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "");
  return result;
}

void test("allows shell reads and ignores other tools", () => {
  for (const input of [payload("gh pr checks 12"), payload("pkill node", "apply_patch")]) {
    const result = run(input);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
  }
});

void test("blocks one line per call with a replacement command", () => {
  for (const [command, fix] of [
    ["pkill node; killall node", "kill <recorded-pid>"],
    ["gh run watch", "gh pr checks <pr> once"],
  ] as const) {
    const result = run(payload(command));
    assert.equal(result.status, 2);
    assert.equal(result.stderr.trim().split("\n").length, 1);
    assert.ok(result.stderr.includes(fix));
  }
});

void test("accepts the polling opt-in only from the hook environment", () => {
  assert.equal(run(payload("gh run watch"), "user-requested").status, 0);
  assert.equal(run(payload("gh run watch; kill -9 -1"), "user-requested").status, 2);
  assert.equal(run(payload("SWARMREADY_GITHUB_POLL=user-requested gh run watch")).status, 2);
});

void test("recommends an allowed bounded GitHub watch", () => {
  const blocked = run(payload("gh run watch 123 --exit-status"));
  assert.equal(blocked.status, 2);
  assert.ok(blocked.stderr.includes("timeout <seconds> gh run watch <id> --exit-status"));
  const allowed = run(payload("timeout 60 gh run watch 123 --exit-status"));
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stderr, "");
});

void test("reports malformed Bash hook input", () => {
  for (const [input, diagnostic] of [
    ["", "pass the PreToolUse JSON payload on stdin"],
    ["{", "pass the PreToolUse JSON payload on stdin"],
    [`\uFEFF${payload("echo safe")}`, "pass the PreToolUse JSON payload on stdin"],
    ['{"hook_event_name":"PreToolUse","tool_name":"Bash"}', "configure Bash PreToolUse"],
    [
      '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":42}}',
      "configure Bash PreToolUse",
    ],
  ] as const) {
    const result = run(input);
    assert.equal(result.status, 2);
    assert.equal(result.stderr.trim().split("\n").length, 1);
    assert.ok(result.stderr.includes(diagnostic));
  }
});

void test("block diagnostics identify the offending segment", () => {
  for (const [command, segment] of [
    ["echo safe; pkill -x sleep", "pkill -x sleep"],
    ["while true; do gh pr checks 12; done", "gh pr checks 12"],
  ] as const) {
    const result = run(payload(command));
    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes(JSON.stringify(segment)), result.stderr);
    assert.equal(result.stderr.split("\n").length, 2);
  }
});

void test("block diagnostics normalize controls and bound the segment", () => {
  const result = run(payload(`pkill '${"x".repeat(100)}\n\u001b[31m'`));
  assert.equal(result.status, 2);
  assert.equal(result.stderr.split("\n").length, 2);
  assert.ok(result.stderr.includes('…"'), result.stderr);
  assert.ok(!result.stderr.includes("\u001b"));
  assert.ok(result.stderr.length < 250);
});

void test("allows scoped signals and bounded reads while blocking broad targets and polling", () => {
  for (const command of [
    "pkill -P $$",
    "pgrep -P $$ | xargs kill",
    "for p in $(pgrep -P $$); do kill $p; done",
    "pgrep -P $$ | while read p; do kill $p; done",
    "setsid node server.js",
    "stdbuf -oL pnpm test",
    "pgrep -P $$ | xargs kill -9",
    "pgrep -P $$ | xargs kill -s TERM",
    "kill $(pgrep -P $$)",
    "kill -- $(pgrep -P $$)",
    "kill -9 $(pgrep --parent $$)",
    "kill 0",
    "kill -TERM 0",
    "kill -- -$$",
    "trap 'kill 0' EXIT",
    "kill -s TERM -- -$(ps -o pgid= $PID)",
    "kill -s TERM -- -$(ps -o pgid= -p $PID)",
    "while [ $i -lt 3 ]; do gh pr view 1; i=$((i+1)); done",
  ])
    assert.equal(run(payload(command)).status, 0, command);
  for (const command of [
    "pkill -P 1",
    "for p in $(pgrep node); do kill $p; done",
    'pgrep node | while IFS= read -r p; do kill -9 "$p"; done',
    "setsid pkill node",
    "stdbuf -oL killall node",
    "ionice -c3 -n7 pkill node",
    "doas -u root pkill node",
    "busybox kill -9 -1",
    "pkill node",
    "killall node",
    "kill -9 -1",
    "kill -9 $(pgrep -P 1)",
    "ps aux | xargs kill",
    "pgrep -P 1 | xargs kill",
    "pgrep -P 1 | xargs kill -9",
    "pgrep -P $$ | xargs kill -- -1",
    "kill $(pgrep node)",
    "kill -s TERM -- -$(ps aux | grep node)",
    "while true; do gh pr view 1; done",
    "while [ $i -lt 3 ]; do gh pr view 1; sleep 5; i=$((i+1)); done",
    "while [ $i -lt 3 ]; do gh pr view 1; done",
  ])
    assert.equal(run(payload(command)).status, 2, command);
});
