import { test } from "node:test";

import fc from "fast-check";

import { ruleHarness } from "../test/rule-harness.ts";

const real = ruleHarness("no-real-time-sleeps");
real.invalid(
  "follows scheduler.wait through imports, destructuring and aliases",
  'import { scheduler as clock } from "node:timers/promises"; const { wait: pause } = clock; await pause(10);',
  "Advance the runner's fake timers",
);
real.invalid(
  "recognizes built-in callback timers",
  "globalThis.setTimeout(() => {}, 1);",
  "globalThis.setTimeout",
);
real.invalid(
  "clock setup without advancement still triggers",
  `import { test } from "node:test";
  test("timer", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    setTimeout(() => {}, 10);
  });`,
  "setTimeout uses a real timer",
);
real.valid(
  "user methods and shadowed timer names are unrelated",
  `
  function custom(setTimeout) { setTimeout(); }
  server.setTimeout(100);
  scheduler.wait(5);
`,
);
real.valid(
  "advances the selected fake timer",
  `import test from "node:test";
  test("timer", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    setTimeout(() => {}, 10);
    t.mock.timers.tick(10);
  });`,
);

const long = ruleHarness("no-long-fixed-sleeps");
long.invalid(
  "resolves a constant delay and includes the threshold",
  'import * as timer from "timers/promises"; const second = 10 ** 3; await timer.setTimeout(second);',
  "fixed 1000 ms",
);
long.invalid(
  "uses the interval delay position",
  "setInterval(() => {}, 1001, 1);",
  "fixed 1001 ms",
);
long.valid(
  "permits subthreshold, dynamic and irrelevant arguments",
  `
  setTimeout(() => {}, 999, 5000);
  setTimeout(() => {}, dynamic);
  server.setTimeout(2000);
`,
);
long.valid(
  "a fixed fake-clock delay consumes no wall time",
  `import { vi } from "vitest";
  function exercise() {
    vi.useFakeTimers();
    setTimeout(() => {}, 2000);
    vi.advanceTimersByTime(2000);
  }
`,
);
ruleHarness("no-long-fixed-sleeps", { maxFixedSleepMs: 20 }).invalid(
  "allows the threshold to be configured",
  "setTimeout(() => {}, 20);",
  "fixed 20 ms",
);

const wall = ruleHarness("no-wall-clock-assertions");
wall.invalid(
  "follows elapsed local bindings into an aliased assertion",
  `import { ok as check } from "node:assert/strict";
  const began = Date.now();
  const elapsed = Date.now() - began;
  const under = elapsed < 100;
  check(under);`,
  "Inject a clock",
);
wall.invalid(
  "checks assertions on the actual subtest context",
  `import { test as root } from "node:test";
  root("outer", (t) => t.test("inner", (sub) => sub.assert.ok(performance.now() - startedAt < 20)));`,
  "sub.assert.ok",
);
wall.invalid(
  "recognizes elapsed time computed from a live date",
  "expect(new Date().getTime() - startedAt).toBe(0);",
  "asserts elapsed wall time",
);
wall.valid(
  "allows fixed dates and an injected clock",
  `
  assert.ok(new Date("2000-01-01").getTime() > 0);
  assert.equal(clock.now() - start, 50);
  function custom(Date, assert) { assert.ok(Date.now() < 20); }
`,
);

const ports = ruleHarness("no-fixed-listen-ports");
ports.invalid(
  "resolves string ports inside locally bound options",
  'const base = 4000; const options = { ["port"]: "" + (base + 5) }; server.listen(options);',
  "fixed TCP port 4005",
);
ports.invalid(
  "resolves string positional ports",
  'server["listen"]("4321");',
  "fixed TCP port 4321",
);
ports.valid(
  "allows ephemeral ports, pipes and shadowed constants",
  `
  const port = 8000;
  function run(port) { server.listen(port); }
  server.listen(0);
  server.listen({port: "0"});
  server.listen("/tmp/test.sock");
  server.listen({port, ...unknownOptions});
`,
);

const handoff = ruleHarness("no-file-handoff-by-existence");
handoff.invalid(
  "checks repeated existence tests inside a wait",
  'import { existsSync as exists } from "node:fs"; while (!exists("ready")) await delay();',
  "existsSync polls for file existence",
);
handoff.invalid(
  "checks retrying access with a successful break",
  'import { access } from "node:fs/promises"; for (;;) { try { await access(path); break; } catch { await retry(); } }',
  "access polls for file existence",
);
handoff.invalid(
  "checks do-while access conditions",
  'import fs from "node:fs"; do { await delay(); } while (!fs.existsSync(path));',
  "Await the writer",
);
handoff.valid(
  "allows single assertions, plain iteration and custom APIs",
  `
  import fs from "fs";
  assert.ok(fs.existsSync(filename));
  for (const file of files) { if (fs.existsSync(file)) collect(file); }
  for (let i = 0; i < files.length; i++) { if (fs.existsSync(files[i])) collect(files[i]); }
  function local(fs) { while (!fs.existsSync(filename)) retry(); }
`,
);

const options = ruleHarness("no-short-runtime-timeouts");
options.invalid(
  "finds constant options on an aliased Node test",
  'import { test as root } from "node:test"; const wait = 2 * 100; const opts = {timeout: wait}; const run = root; run("name", opts, () => {});',
  "200 ms. Set the runtime timeout to at least 5000 ms",
);
options.invalid(
  "finds contextual subtest timeouts",
  'import test from "node:test"; test("outer", (t) => t.test("inner", {timeout: 5}, () => {}));',
  "Test timeout is 5 ms",
);
options.valid(
  "allows disabled, dynamic and boundary values on real test calls",
  `
  import { it } from "node:test";
  it("enough", {timeout: 5000}, fn);
  it("disabled", {timeout: 0}, fn);
  it("negative", {timeout: -1}, fn);
  it("dynamic", {timeout: dynamic}, fn);
  function custom(it) { it("other", {timeout: 10}, fn); }
`,
);
ruleHarness("no-short-runtime-timeouts", { minTimeoutMs: 20 }).invalid(
  "diagnostic names the configured minimum",
  'import test from "node:test"; test({timeout: 19}, () => {});',
  "at least 20 ms",
);
ruleHarness("no-short-runtime-timeouts", { minTimeoutMs: 0 }).invalid(
  "invalid options fail with the valid range",
  "const example = 1;",
  "Value 0 should be > 0.",
);

const skips = ruleHarness("no-skipped-node-tests");
skips.invalid(
  "reports a skip modifier through a scope-resolved alias",
  'import { test as nodeTest } from "node:test"; const omit = nodeTest.skip; omit("flake", fn);',
  'Skipped test "flake"',
);
skips.invalid(
  "rejects a subtest skip option with no quarantine",
  'import test from "node:test"; const opts = {skip: "flake"}; test("outer", (t) => t.test("inner", opts, fn));',
  'Skipped test "inner"',
);
skips.invalid(
  "a contextual reason alone is not a tracked quarantine",
  'import test from "node:test"; test("unreliable", (t) => t.skip("flake"));',
  "quarantine: #1234",
);
skips.invalid(
  "one quarantine cannot cover the next test",
  'import test from "node:test";\n// quarantine: #12 flaky\ntest.skip("first", fn);\ntest.skip("second", fn);',
  'Skipped test "second"',
);
skips.valid(
  "accepts a tracked quarantine immediately above the skip with CRLF",
  'import test from "node:test";\r\n// quarantine: #12 unstable fixture\r\ntest.skip("first", fn);\r\n',
);
skips.valid(
  "accepts explicit platform capability checks and unrelated methods",
  `
  import test from "node:test";
  test("platform", {skip: process.platform === "win32"}, fn);
  test("outer", (t) => { if (process.arch !== "arm64") t.skip("arm64 required"); });
  test("runs", {skip: false}, fn);
  function custom(test) { test.skip("other", fn); }
`,
);

const children = ruleHarness("no-unit-child-processes");
children.invalid(
  "names an aliased Node child-process API",
  'import { spawn as start } from "node:child_process"; start("foo");',
  "spawn starts a child process",
);
children.invalid(
  "detects destructured dynamic imports",
  'const { execFileSync: run } = await import("node:child_process"); run("foo");',
  "execFileSync starts a child process",
);
children.invalid(
  "detects require and Bun execution",
  'require("child_process").fork("foo"); Bun.spawn(["foo"]);',
  "fork starts a child process",
);
children.valid(
  "an unused import and shadowed lookalikes do not execute processes",
  `
  import { spawn } from "child_process";
  function fake(spawn, Bun, require) {
    spawn();
    Bun.spawn(["foo"]);
    require("child_process").fork("foo");
  }
`,
);

handoff.invalid(
  "recognizes a retry callback around a Bun fixture existence check",
  'const file = Bun.file("ready"); await waitFor(() => file.exists());',
  "Bun.file().exists polls",
);

skips.invalid(
  "a quarantine covers one call even when another call shares the line",
  'import test from "node:test";\n// quarantine: #12 flaky\ntest.skip("first", fn); test.skip("second", fn);',
  'Skipped test "second"',
);

void test("the inclusive delay threshold agrees with the configured policy", () => {
  fc.assert(
    fc.property(fc.integer({ min: -5, max: 5 }), (offset) => {
      const source = `const second = 1000; setTimeout(() => {}, second + (${offset}));`;
      if (offset < 0) long.expectValid(source);
      else long.expectInvalid(source, `fixed ${1000 + offset} ms`);
    }),
    { seed: 43893, numRuns: 8 },
  );
});

wall.valid(
  "allows assertions against dates sampled under an advanced mock",
  `
  import test from "node:test";
  test("expiration", (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    const start = Date.now();
    t.mock.timers.tick(10);
    t.assert.equal(Date.now() - start, 10);
  });
`,
);
wall.invalid(
  "an earlier wall-clock sample is still uncontrolled",
  `
  import test from "node:test";
  test("expiration", (t) => {
    const start = Date.now();
    t.mock.timers.enable({ apis: ["Date"] });
    t.mock.timers.tick(10);
    t.assert.equal(Date.now() - start, 10);
  });
`,
  "asserts elapsed wall time",
);
