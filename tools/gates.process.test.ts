import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { runCommandAsync } from "./git.ts";

const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "swarmready-gates-fixtures-"));
after(() => rm(fixtureRoot, { recursive: true, force: true }));

void test("gates receive EOF on stdin", async (t) => {
  const cwd = await gateFixture(t);
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: {
        "format:check": "node -e 'process.stdin.resume()'",
        lint: "node -e ''",
        typecheck: "node -e ''",
        check: "node -e ''",
        test: "node -e ''",
      },
    }),
  );
  const result = await runCommandAsync(
    "env",
    ["SWARMREADY_GATE_TIMEOUT_MS=3000", process.execPath, "gates.ts"],
    cwd,
    10000,
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

void test("commands receive explicit stdin", async () => {
  const result = await runCommandAsync(
    process.execPath,
    ["-e", "process.stdin.pipe(process.stdout)"],
    process.cwd(),
    {
      timeout: 3000,
      input: "fixture input\n",
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "fixture input\n");
});

void test("a flooding gate stops at the output limit and reports truncation", async (t) => {
  const cwd = await gateFixture(t);
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: {
        "format:check": "yes",
        lint: "node -e ''",
        typecheck: "node -e ''",
        check: "node -e ''",
        test: "node -e ''",
      },
    }),
  );
  const result = await runCommandAsync(
    "env",
    ["SWARMREADY_GATE_TIMEOUT_MS=10000", process.execPath, "gates.ts", "--json"],
    cwd,
    20000,
  );
  assert.equal(result.status, 2, result.stderr);
  const firstLine = result.stdout.split("\n")[0];
  assert.ok(firstLine !== undefined);
  const report = JSON.parse(firstLine) as {
    details: string[];
    truncated: number;
    log: string;
  };
  assert.match(
    report.details.join("\n"),
    /stdout exceeded the 4194304-byte output limit; output truncated/u,
  );
  assert.ok(report.truncated > 0);
  const output = await readFile(report.log);
  assert.ok(output.length < 4 * 1024 * 1024 + 256);
  t.after(() => rm(path.dirname(report.log), { recursive: true, force: true }));
});

void test("gates summarize success and retain capped failure output", async (t) => {
  const cwd = await gateFixture(t);
  const advisory = "fixture.ts: swarmready-check(line-headroom): 9/10 lines";
  const scripts = {
    "format:check": "node -e 'console.log(1)'",
    lint: `node -e 'console.error("${advisory}"); console.error("unrelated stderr")'`,
    typecheck: "node -e 'console.log(1)'",
    test: "node -e 'console.log(1)'",
    check: "node -e 'console.log(1)'",
  };
  const manifest = path.join(cwd, "package.json");
  await writeFile(manifest, JSON.stringify({ type: "module", scripts }));
  await warmPnpm(cwd);
  const green = await runCommandAsync(process.execPath, ["gates.ts"], cwd);
  assert.equal(green.status, 0, green.stderr);
  assert.match(green.stdout, /^swarmready-check\(gates\): passed \(\d+\.\d+s\)\n$/u);
  assert.equal(green.stderr, `${advisory}\n`);
  scripts.lint = "node -e 'console.log(1)'";

  scripts.test = "node -e 'console.error(\"UNEXPECTED TEST RUN\"); process.exitCode = 1'";
  scripts["format:check"] =
    "node -e 'console.log(Array(45).fill(7).join(String.fromCharCode(10))); process.exitCode = 1'";
  await writeFile(manifest, JSON.stringify({ type: "module", scripts }));
  const red = await runCommandAsync(process.execPath, ["gates.ts"], cwd);
  assert.equal(red.status, 1);
  assert.equal(red.stdout, "");
  assert.match(red.stderr, /test\): skipped because a prerequisite gate failed/u);
  assert.doesNotMatch(red.stderr, /UNEXPECTED TEST RUN/u);
  assert.equal(red.stderr.match(/^7$/gmu)?.length, 40);
  assert.equal(red.stderr.trimEnd().split("\n").at(-1), "Next: pnpm format");
  const log = /full output: (.*)\)$/mu.exec(red.stderr)?.[1];
  assert.ok(log !== undefined);
  t.after(() => rm(path.dirname(log), { recursive: true, force: true }));
  assert.equal((await readFile(log, "utf8")).match(/^7$/gmu)?.length, 45);

  scripts["format:check"] = "node -e 'console.log(1)'";
  scripts.test = "env -u NODE_TEST_CONTEXT node --test --test-reporter=spec fixture.test.js";
  await writeFile(
    path.join(cwd, "fixture.test.js"),
    `
    import { test } from "node:test";
    for (let index = 0; index < 50; index++) test(\`passing test \${index}\`, () => {});
    test("late failing test", () => { throw new Error("fixture failure"); });
  `,
  );
  await writeFile(manifest, JSON.stringify({ type: "module", scripts }));
  const failedTest = await runCommandAsync(process.execPath, ["gates.ts", "--json"], cwd);
  assert.equal(failedTest.status, 1, failedTest.stdout + failedTest.stderr);
  const reports = failedTest.stdout
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          check: string;
          severity: string;
          details: string[];
          truncated: number;
          log: string;
        },
    );
  assert.deepEqual(
    reports.map(({ check, severity }) => [check, severity]),
    [
      ["format:check", "ok"],
      ["lint", "ok"],
      ["typecheck", "ok"],
      ["check", "ok"],
      ["test", "error"],
    ],
  );
  const testFailure = reports.at(-1);
  assert.ok(testFailure !== undefined);
  assert.match(testFailure.details.join("\n"), /late failing test/u);
  assert.ok(testFailure.truncated > 0);
  t.after(() => rm(path.dirname(testFailure.log), { recursive: true, force: true }));
});

async function gateFixture(t: TestContext): Promise<string> {
  const cwd = await mkdtemp(path.join(fixtureRoot, "fixture-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  assert.equal((await runCommandAsync("git", ["init", "--quiet"], cwd)).status, 0);
  await Promise.all(
    ["gates.ts", "git.ts", "diagnostic.ts"].map((file) =>
      copyFile(new URL(`./${file}`, import.meta.url), path.join(cwd, file)),
    ),
  );
  return cwd;
}

async function processFixture(t: TestContext): Promise<string> {
  const cwd = await gateFixture(t);
  await writeFile(
    path.join(cwd, "fixture.js"),
    `import { spawn } from "node:child_process";
     import { renameSync, writeFileSync } from "node:fs";
     // Write then rename so pollers never read a truncated PID file.
     const writePid = (file, pid) => {
       writeFileSync(file + ".tmp", String(pid));
       renameSync(file + ".tmp", file);
     };
     const name = process.argv[2];
     if (process.env.GATE_TEST_IGNORE_TERM === "1") process.on("SIGTERM", () => {});
     if (name === "parent") {
       spawn(process.execPath, ["fixture.js", "grandchild"], { stdio: "inherit" });
     }
     if (name === "escape-parent" && process.env.GATE_TEST_ESCAPE === "1") {
       // On Linux, detached starts the child in a new session (setsid).
       const escaped = spawn(process.execPath, ["fixture.js", "escaped"], {
         detached: true, stdio: "inherit",
       });
       writePid("escaped.pid", escaped.pid);
       escaped.unref();
     }
     if (name !== "escaped") writePid(name + ".pid", process.pid);
     if (name !== "escape-parent" || process.env.GATE_TEST_EXIT !== "1") {
       setTimeout(() => {}, 60000);
     }`,
  );
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: {
        "format:check": "node fixture.js direct",
        lint: "node fixture.js parent",
        typecheck: "node fixture.js escape-parent",
        check: "node -e ''",
        test: "node -e ''",
      },
    }),
  );
  await warmPnpm(cwd);
  return cwd;
}

async function warmPnpm(cwd: string): Promise<void> {
  const result = await runCommandAsync("pnpm", ["--silent", "run", "check"], cwd);
  assert.equal(result.status, 0, `Fixture pnpm warmup failed: ${result.stdout}${result.stderr}`);
}

async function fixturePid(cwd: string, name: string): Promise<number | undefined> {
  try {
    const pid = Number(await readFile(path.join(cwd, `${name}.pid`), "utf8"));
    assert.ok(Number.isSafeInteger(pid) && pid > 0, `Invalid PID in ${name}.pid: ${pid}`);
    return pid;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

async function assertStopped(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    // A container's PID 1 may leave killed descendants as zombies.
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    if (/^State:\s+Z/mu.test(status)) return;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await delay(20);
  }
  assert.fail(`Fixture process ${pid} survived gate shutdown.`);
}

void test(
  "gates time out even when a descendant in a new session holds the pipes",
  {
    timeout: 25000,
  },
  async (t) => {
    const cwd = await processFixture(t);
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
  const cwd = await processFixture(t);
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
  const cwd = await processFixture(t);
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
  const cwd = await processFixture(t);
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
