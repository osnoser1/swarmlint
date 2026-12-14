import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { gateFixture, warmPnpm } from "./gates-test-fixture.ts";
import { runCommandAsync } from "./git.ts";

const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "swarmready-gates-fixtures-"));
after(() => rm(fixtureRoot, { recursive: true, force: true }));

void test("test workers restore the previous Node options", async () => {
  const result = await runCommandAsync(
    "env",
    [
      "NODE_TEST_CONTEXT=child-v8",
      "NODE_OPTIONS=",
      "SWARMREADY_GATE_NODE_OPTIONS=--no-warnings",
      process.execPath,
      "--import",
      new URL("./gates-reporter.ts", import.meta.url).href,
      "-p",
      "process.env.NODE_OPTIONS",
    ],
    process.cwd(),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "--no-warnings");
});

void test("gates receive EOF on stdin", async (t) => {
  const cwd = await gateFixture(t, fixtureRoot);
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
  const cwd = await gateFixture(t, fixtureRoot);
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
  const cwd = await gateFixture(t, fixtureRoot);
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
  assert.match(red.stderr, /… \d+ earlier lines omitted \(full output: .+\)/u);
  assert.equal(red.stderr.trimEnd().split("\n").at(-1), "Next: pnpm format");
  const log = /full output: (.*)\)$/mu.exec(red.stderr)?.[1];
  assert.ok(log !== undefined);
  t.after(() => rm(path.dirname(log), { recursive: true, force: true }));
  assert.equal((await readFile(log, "utf8")).match(/^7$/gmu)?.length, 45);

  scripts["format:check"] = "node -e 'console.log(1)'";
  scripts.test = "env -u NODE_TEST_CONTEXT node --test fixture.test.js";
  await writeFile(
    path.join(cwd, "fixture.test.js"),
    `
    import { test } from "node:test";
    for (let index = 0; index < 50; index++) test(\`passing test \${index}\`, () => {});
    for (let index = 0; index < 6; index++)
      test(\`failing test \${index}\`, () => { throw new Error("fixture failure"); });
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
  assert.deepEqual(
    testFailure.details.slice(0, 6),
    Array.from({ length: 6 }, (_, index) => `✖ failing test ${index}`),
  );
  assert.ok(testFailure.truncated > 0);
  t.after(() => rm(path.dirname(testFailure.log), { recursive: true, force: true }));
});
