import { ruleHarness } from "../test/rule-harness.ts";

const wall = ruleHarness("no-wall-clock-assertions");
wall.valid(
  "an assertion can verify the type of a timestamp",
  'import assert from "node:assert/strict"; assert.equal(typeof Date.now(), "number");',
);
wall.valid(
  "an assertion can verify a date object",
  'import assert from "node:assert/strict"; assert.equal(isDate(new Date()), true);',
);
wall.valid(
  "an assertion can verify date-shaped schema data",
  'import { deepStrictEqual } from "node:assert/strict"; deepStrictEqual(schema.match({ d: new Date() }));',
);
wall.valid(
  "a timestamp cutoff and an unused expectation do not assert elapsed time",
  "assert.ok(Date.now() > cutoff); expect(Date.now() - startedAt);",
);
wall.invalid(
  "an assertion compares elapsed time against a fixed deadline",
  `import assert from "node:assert/strict";
  assert.ok(Date.now() - startedAt < 8000);`,
  "asserts elapsed wall time",
);
wall.invalid(
  "a matcher compares a local holding elapsed time",
  `import { expect } from "vitest";
  const elapsed = performance.now() - startedAt;
  expect(elapsed).not.toBeLessThan(8000);`,
  "asserts elapsed wall time",
);

const real = ruleHarness("no-real-time-sleeps");
real.invalid(
  "recognizes a renamed Node promisify wrapping a global timer",
  'import { promisify as wrap } from "node:util"; const sleep = wrap(setTimeout); await sleep(5000);',
  "setTimeout uses a real timer",
);
real.invalid(
  "recognizes a default Node util import wrapping a timer",
  'import util from "node:util"; const sleep = util.promisify(setTimeout); await sleep(5000);',
  "setTimeout uses a real timer",
);
real.valid(
  "a locally shadowed promisify is unrelated to the Node API",
  `import { promisify } from "node:util";
  async function run(promisify) { const sleep = promisify(setTimeout); await sleep(5000); }`,
);
const long = ruleHarness("no-long-fixed-sleeps");
long.invalid(
  "starts reading the delay at argument zero after promisification",
  `import * as util from "node:util";
  import { setTimeout as timer } from "node:timers";
  const sleep = util.promisify(timer);
  await sleep(5000);`,
  "fixed 5000 ms",
);
long.valid(
  "a promisified short timer and extra immediate arguments do not imply a long delay",
  `import { promisify } from "node:util";
  const sleep = promisify(setTimeout);
  await sleep(10, 5000);
  setImmediate(callback, 5000);`,
);
ruleHarness("no-unit-child-processes").invalid(
  "follows a promisified child process alias to the actual invocation",
  `import { promisify } from "node:util";
  import { exec as run } from "node:child_process";
  const execAsync = promisify(run);
  await execAsync("fixture");`,
  "exec starts a child process",
);

const customLane = { runtimeFilePattern: String.raw`(?:^|/)fixture\.ts$` };
ruleHarness("no-real-time-sleeps", customLane).valid(
  "a custom runtime lane permits a real timer",
  "setTimeout(callback, 5000);",
);
ruleHarness("no-long-fixed-sleeps", customLane).valid(
  "a custom runtime lane honors a documented real timeout regression",
  'import { setTimeout } from "node:timers/promises";\n// timing-exception: no-long-fixed-sleeps #16 Time expiry\nawait setTimeout(5000);',
);
ruleHarness("no-fixed-listen-ports", customLane).valid(
  "a custom runtime lane honors an isolated port exception",
  "// timing-exception: no-fixed-listen-ports #16 Isolated fixture\nserver.listen(4321);",
);
ruleHarness("no-short-runtime-timeouts", customLane).valid(
  "a custom runtime lane honors a short contract deadline",
  'import test from "node:test";\n// timing-exception: no-short-runtime-timeouts #16 Contract deadline\ntest("timeout", { timeout: 5 }, fn);',
);
ruleHarness("no-wall-clock-assertions", customLane).valid(
  "a custom performance lane honors a calibrated measurement exception",
  "// timing-exception: no-wall-clock-assertions #16 Calibrated benchmark\nassert.ok(Date.now() - start < 10);",
);
ruleHarness("no-unit-child-processes", customLane).valid(
  "a custom process lane permits a fixture process",
  'import { spawn } from "node:child_process"; spawn("fixture");',
);
ruleHarness("no-real-time-sleeps", { runtimeFilePattern: "[" }).invalid(
  "invalid regular expressions fail with the rule and option",
  "const example = 1;",
  "runtimeFilePattern",
);
