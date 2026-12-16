import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { classifyFailure, parseSignatures } from "./classifier.ts";

function fixture(name: string): string {
  return readFileSync(new URL(`../test/fixtures/ci-recovery/${name}.log`, import.meta.url), "utf8");
}

function failedStep(output: string): string {
  return `##[group]Run example-command\n##[endgroup]\n${output}\nProcess completed with exit code 1.\n`;
}

const cases = [
  ["registry-connection", "infrastructure", fixture("infrastructure")],
  [
    "runner-communication",
    "infrastructure",
    failedStep("The hosted runner lost communication with the server."),
  ],
  ["npm-connection", "infrastructure", failedStep("npm error code ECONNRESET")],
  ["disk-full", "environment", fixture("environment")],
  ["runner-oom", "environment", failedStep("The container terminated with reason OOMKilled")],
  ["confirmed-test-retry", "intermittent-test", fixture("intermittent-test")],
  [null, "functional-defect", fixture("functional-defect")],
] as const;

for (const [signature, classification, log] of cases) {
  await test(`classifies ${signature ?? classification}`, () => {
    const result = classifyFailure({ complete: true, logs: [log] });
    assert.equal(result.classification, classification);
    assert.deepEqual(result.signatures, signature === null ? [] : [signature]);
  });
}

await test("infrastructure and environment retain precedence when every job is transient", () => {
  const logs = [fixture("intermittent-test"), fixture("environment")];
  assert.deepEqual(classifyFailure({ complete: true, logs }).testIds, []);
  assert.equal(classifyFailure({ complete: true, logs }).classification, "environment");
  logs.push(fixture("infrastructure"));
  const result = classifyFailure({ complete: true, logs });
  assert.equal(result.classification, "infrastructure");
  assert.deepEqual(result.testIds, []);
  assert.deepEqual(result, classifyFailure({ complete: true, logs: logs.reverse() }));
});

await test("functional jobs and undelimitable logs veto transient evidence", () => {
  for (const logs of [
    [fixture("infrastructure"), fixture("functional-defect")],
    [fixture("recovered-network")],
    [fixture("undelimited")],
    [fixture("functional-defect") + fixture("infrastructure")],
  ]) {
    const result = classifyFailure({ complete: true, logs });
    assert.equal(result.classification, "functional-defect");
    assert.deepEqual(result.signatures, []);
  }
});

await test("detail groups within a failing step are not step boundaries", () => {
  const result = classifyFailure({
    complete: true,
    logs: [failedStep("npm error code ECONNRESET\n##[group]Diagnostics\n##[endgroup]")],
  });
  assert.equal(result.classification, "infrastructure");
});

await test("missing, blank, and explicitly partial samples fail closed", () => {
  const log = fixture("infrastructure");
  for (const sample of [
    { complete: true, logs: [] },
    { complete: true, logs: [log, null] },
    { complete: true, logs: [log, " \n"] },
    { complete: false, logs: [log] },
  ]) {
    const result = classifyFailure(sample);
    assert.equal(result.classification, "functional-defect");
    assert.equal(result.complete, false);
    assert.deepEqual(result.signatures, []);
  }
});

await test("test IDs are validated, deduplicated and sorted", () => {
  const logs = [
    fixture("intermittent-test"),
    failedStep(
      "SWARMREADY_INTERMITTENT_TEST a/test.js::opens\nSWARMREADY_INTERMITTENT_TEST @invalid-id",
    ),
  ];
  assert.deepEqual(classifyFailure({ complete: true, logs }).testIds, [
    "a/test.js::opens",
    "checkout.test.ts::loads-cart",
  ]);
  assert.equal(
    classifyFailure({
      complete: true,
      logs: [failedStep("SWARMREADY_INTERMITTENT_TEST @invalid-id")],
    }).classification,
    "functional-defect",
  );
});

await test("consumer signatures extend the defaults and require valid records", () => {
  const signatures = parseSignatures([
    {
      id: "worker-boot",
      classification: "environment",
      pattern: "^worker image boot interrupted$",
    },
  ]);
  const result = classifyFailure(
    { complete: true, logs: [failedStep("worker image boot interrupted")] },
    signatures,
  );
  assert.equal(result.classification, "environment");
  assert.deepEqual(result.signatures, ["worker-boot"]);
  assert.equal(
    classifyFailure({ complete: true, logs: [fixture("environment")] }, signatures).classification,
    "environment",
  );
  assert.throws(() =>
    parseSignatures([{ id: "disk-full", classification: "environment", pattern: "abc" }]),
  );
  assert.throws(() =>
    parseSignatures([{ id: "custom", classification: "environment", pattern: "[" }]),
  );
  assert.throws(() =>
    parseSignatures([{ id: "custom", classification: "unknown", pattern: "abc" }]),
  );
});

await test("an error followed by more output still marks the step as failed", () => {
  const log =
    failedStep("npm error code ECONNRESET") +
    "##[group]Run reporter\n##[endgroup]\n##[error]3 tests failed\nUploading report\n";
  assert.equal(
    classifyFailure({ complete: true, logs: [log] }).classification,
    "functional-defect",
  );
});

await test("a nested Run group cannot hide earlier output from the failing step", () => {
  const log = failedStep(
    "AssertionError: wrong result\n##[group]Run diagnostics\n##[endgroup]\nnpm error code ECONNRESET",
  );
  assert.equal(
    classifyFailure({ complete: true, logs: [log] }).classification,
    "functional-defect",
  );
});

await test("a later assertion vetoes a transient signature in the same step", () => {
  const log = failedStep("npm error code ECONNRESET\nAssertionError: wrong result");
  assert.equal(
    classifyFailure({ complete: true, logs: [log] }).classification,
    "functional-defect",
  );
});

// Excerpts captured from failing runs of each reporter. Keep Vitest's SGR bytes.
for (const reporter of ["vitest", "pytest", "node-spec", "playwright", "node-tap"]) {
  await test(`a later ${reporter} failure vetoes a transient signature`, () => {
    const log = failedStep(`npm error code ECONNRESET\n${fixture(`${reporter}-failure`)}`);
    const result = classifyFailure({ complete: true, logs: [log] });
    assert.equal(result.classification, "functional-defect");
    assert.deepEqual(result.signatures, []);
  });
}

await test("each pytest failure marker vetoes a transient signature on its own", () => {
  for (const line of fixture("pytest-failure").trimEnd().split("\n")) {
    const log = failedStep(`npm error code ECONNRESET\n${line}`);
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
      line,
    );
  }
});

// Captured reporter output, including tracebacks shown by --rerun-show-tracebacks.
for (const reporter of [
  "playwright-flaky",
  "pytest-rerun",
  "pytest-rerun-native",
  "npm-econnreset",
]) {
  await test(`real ${reporter} output preserves a transient classification`, () => {
    const output = fixture(reporter);
    const log = failedStep(
      reporter === "npm-econnreset" ? output : `npm error code ECONNRESET\n${output}`,
    );
    const result = classifyFailure({ complete: true, logs: [log] });
    assert.equal(result.classification, "infrastructure");
    assert.deepEqual(result.signatures, ["npm-connection"]);
  });
}

await test("a terminal pytest failure still vetoes a transient after a rerun traceback", () => {
  const log = failedStep(`npm error code ECONNRESET\n${fixture("pytest-rerun-mixed")}`);
  assert.equal(
    classifyFailure({ complete: true, logs: [log] }).classification,
    "functional-defect",
  );
});

await test("a quiet failure in a later pytest run vetoes a transient after a passing rerun", () => {
  const log = failedStep(`npm error code ECONNRESET\n${fixture("pytest-rerun-then-failure")}`);
  assert.equal(
    classifyFailure({ complete: true, logs: [log] }).classification,
    "functional-defect",
  );
});

// Captures from pytest-rerunfailures 16.6.1 and node --test's TAP reporter.
for (const [pytestOutput, tapOutput, classification] of [
  ["pytest-rerun-quiet", "", "infrastructure"],
  ["pytest-rerun-quiet", fixture("node-tap-rerun-followup"), "functional-defect"],
  ["pytest-rerun-extra-quiet", fixture("node-tap-rerun-followup"), "functional-defect"],
  ["pytest-rerun-quiet-mixed", "", "functional-defect"],
] as const) {
  const followup = tapOutput ? " followed by a TAP failure" : "";
  await test(`${pytestOutput}${followup} is classified as ${classification}`, () => {
    const log = failedStep(`npm error code ECONNRESET\n${fixture(pytestOutput)}${tapOutput}`);
    assert.equal(classifyFailure({ complete: true, logs: [log] }).classification, classification);
  });
}

for (const [name, end] of [
  ["separator", "=========================="],
  ["test result", "PASSED flaky/test_flaky.py::test_flaky"],
  ["final summary", "2 passed, 1 rerun in 0.01s"],
  ["empty final summary", "no tests ran in 0.01s"],
]) {
  await test(`a pytest ${name} closes the rerun traceback`, () => {
    const log = failedStep(
      `npm error code ECONNRESET\nRERUN flaky/test_flaky.py::test_flaky\nAssertionError: first attempt fails\n${end}`,
    );
    assert.equal(classifyFailure({ complete: true, logs: [log] }).classification, "infrastructure");
  });
}

await test("passing summaries and unrelated failure text preserve a transient classification", () => {
  const log = failedStep(
    [
      "npm error code ECONNRESET",
      "ℹ fail 0",
      "✖ Download failed",
      "  1 passed",
      "  0 failed",
      "  1 failed to download a package",
      "FAILED to contact the registry",
      "FAILED - RETRYING: [::1]: Wait for registry (3 retries left).",
      "========================= 1 passed in 0.01s ==========================",
    ].join("\n"),
  );
  const result = classifyFailure({ complete: true, logs: [log] });
  assert.equal(result.classification, "infrastructure");
  assert.deepEqual(result.signatures, ["npm-connection"]);
});

await test("log-only samples cannot ignore a final step with no conclusion marker", () => {
  const log =
    failedStep("npm error code ECONNRESET") +
    "##[group]Run tests\n##[endgroup]\nAssertionError: wrong result\n";
  assert.equal(
    classifyFailure({ complete: true, logs: [log] }).classification,
    "functional-defect",
  );
});
