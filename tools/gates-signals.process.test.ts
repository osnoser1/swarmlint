import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { assertStopped, fixturePid, processFixture } from "./gates-test-fixture.ts";
import { runCommandAsync } from "./git.ts";

const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "swarmready-gates-fixtures-"));
after(() => rm(fixtureRoot, { recursive: true, force: true }));

void test(
  "gates time out even when a descendant in a new session holds the pipes",
  {
    timeout: 25000,
  },
  async (t) => {
    const cwd = await processFixture(t, fixtureRoot);
    try {
      const result = await runCommandAsync(
        "env",
        [
          "SWARMREADY_GATE_TIMEOUT_MS=5000",
          "GATE_TEST_ESCAPE=1",
          process.execPath,
          "gates.ts",
          "--json",
        ],
        cwd,
        15000,
      );
      assert.equal(result.timedOut, false, result.stdout + result.stderr);
      assert.equal(result.status, 2, result.stdout + result.stderr);
      for (const check of ["format:check", "lint", "typecheck"]) {
        assert.match(
          result.stdout,
          new RegExp(
            `"check":"${check}","severity":"error","problem":"Timed out after 5000 ms`,
            "u",
          ),
        );
      }
      for (const name of ["direct", "parent", "grandchild", "escape-parent"]) {
        const pid = await fixturePid(cwd, name);
        assert.ok(pid !== undefined, `Missing fixture PID file: ${name}.pid`);
        await assertStopped(pid);
      }
      const escaped = await fixturePid(cwd, "escaped");
      assert.ok(
        escaped !== undefined,
        "The escaped process must start to exercise inherited pipes.",
      );
      process.kill(escaped, 0);
    } finally {
      const escaped = await fixturePid(cwd, "escaped");
      if (escaped !== undefined) process.kill(escaped, "SIGKILL");
    }
  },
);

void test("a successful command exits promptly with a descendant holding its pipes", async (t) => {
  const cwd = await processFixture(t, fixtureRoot);
  try {
    const result = await runCommandAsync(
      "env",
      ["GATE_TEST_ESCAPE=1", "GATE_TEST_EXIT=1", process.execPath, "fixture.js", "escape-parent"],
      cwd,
      5000,
    );
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.executionError, false, result.stderr);
    assert.equal(result.status, 0, result.stderr);
    const escaped = await fixturePid(cwd, "escaped");
    assert.ok(escaped !== undefined, "Missing fixture PID file: escaped.pid");
    process.kill(escaped, 0);
  } finally {
    const escaped = await fixturePid(cwd, "escaped");
    if (escaped !== undefined) process.kill(escaped, "SIGKILL");
  }
});

void test("SIGTERM shuts down all active gate groups", { timeout: 25000 }, async (t) => {
  const cwd = await processFixture(t, fixtureRoot);
  const controller = new AbortController();
  const gate = spawn(process.execPath, ["gates.ts"], {
    cwd,
    env: { ...process.env, SWARMREADY_GATE_TIMEOUT_MS: "60000", GATE_TEST_ESCAPE: "0" },
    stdio: "ignore",
  });
  const exited = once(gate, "exit");
  t.after(() => {
    controller.abort();
    gate.kill("SIGTERM");
  });
  const deadline = performance.now() + 15000;
  const pids: number[] = [];
  for (const name of ["direct", "parent", "grandchild", "escape-parent"]) {
    let pid = await fixturePid(cwd, name);
    while (pid === undefined && performance.now() < deadline) {
      await delay(20, undefined, { signal: controller.signal });
      pid = await fixturePid(cwd, name);
    }
    assert.ok(pid !== undefined, `The ${name} process did not become ready.`);
    pids.push(pid);
  }
  assert.ok(gate.kill("SIGTERM"));
  assert.deepEqual(await exited, [143, null]);
  await Promise.all(pids.map(assertStopped));
});

void test("SIGHUP shuts down all active gate groups", { timeout: 25000 }, async (t) => {
  const cwd = await processFixture(t, fixtureRoot);
  const gate = spawn(process.execPath, ["gates.ts"], {
    cwd,
    env: { ...process.env, SWARMREADY_GATE_TIMEOUT_MS: "60000", GATE_TEST_IGNORE_TERM: "1" },
    stdio: "ignore",
  });
  const exited = once(gate, "exit");
  const pids: number[] = [];
  t.after(() => {
    gate.kill("SIGKILL");
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
  });
  const deadline = performance.now() + 15000;
  for (const name of ["direct", "parent", "grandchild", "escape-parent"]) {
    let pid = await fixturePid(cwd, name);
    while (pid === undefined && performance.now() < deadline) {
      await delay(20);
      pid = await fixturePid(cwd, name);
    }
    assert.ok(pid !== undefined, `The ${name} process did not become ready.`);
    pids.push(pid);
  }
  assert.ok(gate.kill("SIGHUP"));
  assert.deepEqual(await exited, [129, null]);
  await Promise.all(pids.map(assertStopped));
});
