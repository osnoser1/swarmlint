import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { classifyFailure, parseSignatures } from "./classifier.ts";

const fixtures = new URL("../test/fixtures/ci-recovery/", import.meta.url);

function fixture(name: string): string {
  return readFileSync(new URL(`${name}.log`, fixtures), "utf8");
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

await test("only a confirmed pytest rerun pass can remove a base veto in reporter fixtures", () => {
  // Freeze the original raw-line veto for reporter excerpts after a transient.
  const baseVeto = /^\s*(?:AssertionError\b|not ok \d+\b|FAIL\s+|\d+ tests? failed\b)/mu;
  const confirmedRerunPasses = new Set(["pytest-rerun-native"]);
  for (const file of readdirSync(fixtures).filter((file) => file.endsWith(".log"))) {
    const name = file.slice(0, -4);
    const output = fixture(name);
    if (output.includes("##[group]Run ") || !baseVeto.test(output)) continue;
    const log = failedStep(`npm error code ECONNRESET\n${output}`);
    const expected = confirmedRerunPasses.has(name) ? "infrastructure" : "functional-defect";
    assert.equal(classifyFailure({ complete: true, logs: [log] }).classification, expected, file);
  }
});

await test("c8 and make output preserve the veto from a failing runner after a quiet rerun", () => {
  const captures = readdirSync(fixtures).filter((file) => /^pytest-rerun-(?:c8|make)-/u.test(file));
  assert.equal(captures.length, 10);
  for (const file of captures) {
    const log = failedStep(`npm error code ECONNRESET\n${fixture(file.slice(0, -4))}`);
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
      file,
    );
  }
});

await test("an unconfirmed native pytest assertion still vetoes a retry", () => {
  const trace = fixture("pytest-rerun-native").split("PASSED ")[0];
  for (const ending of [
    "",
    "==========================",
    "2 passed, 1 rerun in 0.01s",
    "no tests ran in 0.01s",
    "PASSED flaky/test_flaky.py::test_other",
    "============================= test session starts ==============================\nPASSED flaky/test_flaky.py::test_flaky",
    "TAP version 13\nPASSED flaky/test_flaky.py::test_flaky",
  ]) {
    const log = failedStep(`npm error code ECONNRESET\n${trace}${ending}`);
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
      ending,
    );
  }
});

await test("a pytest pass cannot erase a different failure marker inside the report", () => {
  for (const marker of [
    "AssertionError [ERR_ASSERTION]: wrong result",
    "  AssertionError: wrong result",
    "AssertionError\x1b[0ms",
    "not ok 1",
    "    FAIL test.ts",
    "1 test failed",
    "ℹ fail 1",
    "1 failed",
  ]) {
    const trace = fixture("pytest-rerun-native").replace(
      "AssertionError: first attempt fails",
      marker,
    );
    const log = failedStep(`npm error code ECONNRESET\n${trace}`);
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
      marker,
    );
  }
});

await test("a later pytest pass cannot claim a native assertion from another reporter", () => {
  const native = fixture("pytest-rerun-native");
  for (const trace of [
    native.split("\n").slice(1).join("\n"),
    native.replace("Traceback (most recent call last):\n", ""),
    native.replace('  File "', 'TAP version 13\n  File "'),
    native.replace(
      '  File "flaky/test_flaky.py", line 6, in test_flaky\n    assert not first, "first attempt fails"\n',
      "",
    ),
  ]) {
    const log = failedStep(`npm error code ECONNRESET\n${trace}`);
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
    );
  }
});

await test("a quiet pytest assertion requires passing progress and a location in the same test file", () => {
  const quiet = fixture("pytest-rerun-extra-quiet");
  for (const trace of [
    quiet.replace("R..", "R.F"),
    quiet.replace("flaky/test_flaky.py:6:", "other/test_later.py:6:"),
    quiet.replace("flaky/test_flaky.py:6: AssertionError", "1 passed in 0.01s"),
    quiet.replace("flaky/test_flaky.py:6: AssertionError", "=========================="),
    quiet.replace("flaky/test_flaky.py:6: AssertionError", ""),
  ]) {
    const log = failedStep(`npm error code ECONNRESET\n${trace}`);
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
    );
  }
});

await test("a pytest boundary cannot make an unresolved E assertion eligible for retry", () => {
  const trace = fixture("pytest-rerun-extra-quiet")
    .replace("R..", "R.F")
    .replace("flaky/test_flaky.py:6: AssertionError\n", "");
  for (const boundary of [
    "==========================",
    "2 passed, 1 rerun in 0.01s",
    "no tests ran in 0.01s",
    "RERUN flaky/test_flaky.py::test_other",
  ]) {
    const log = failedStep(
      `npm error code ECONNRESET\n${trace}${boundary}\nPASSED flaky/test_flaky.py::test_flaky`,
    );
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
      boundary,
    );
  }
});

await test("the pytest PASSES heading can follow quiet passing progress before the rerun summary", () => {
  const trace = fixture("pytest-rerun-quiet").replace(
    "\n=========================== rerun test summary info",
    "\n==================================== PASSES ====================================\n=========================== rerun test summary info",
  );
  const log = failedStep(`npm error code ECONNRESET\n${trace}`);
  assert.equal(classifyFailure({ complete: true, logs: [log] }).classification, "infrastructure");
});

await test("a rerun report cannot absorb an assertion from a later runner", () => {
  for (const marker of ["AssertionError: wrong result", "E   assert 1 == 2"]) {
    const trace = fixture("pytest-rerun-extra-quiet");
    const log = failedStep(
      `npm error code ECONNRESET\n${trace}${marker}\nPASSED flaky/test_flaky.py::test_flaky`,
    );
    assert.equal(
      classifyFailure({ complete: true, logs: [log] }).classification,
      "functional-defect",
      marker,
    );
  }
});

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
