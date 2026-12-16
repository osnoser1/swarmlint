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

const networkFailures = [
  ["pnpm-fetch-503", "pnpm-connection"],
  ["pnpm-resolver-network", "pnpm-connection"],
  ["pnpm-tarball-503", "pnpm-connection"],
  ["pnpm-meta-reset", "pnpm-connection"],
  ["git-remote-502", "git-remote-transient"],
  ["git-rpc-502", "git-remote-transient"],
] as const;

for (const [name, signature] of networkFailures) {
  await test(`classifies ${name} and lets a later assertion veto it`, () => {
    const log = fixture(name);
    const failure = classifyFailure({ complete: true, logs: [failedStep(log)] });
    assert.equal(failure.classification, "infrastructure");
    assert.deepEqual(failure.signatures, [signature]);
    const assertion = classifyFailure({
      complete: true,
      logs: [failedStep(`${log}AssertionError: wrong result`)],
    });
    assert.equal(assertion.classification, "functional-defect");
    assert.deepEqual(assertion.signatures, []);
  });
}

await test("recognizes network diagnostic variants", () => {
  const cases = [
    ["pnpm-connection", "Error: ERR_PNPM_RESOLVING_NPM_RESOLVER_NETWORK_ERROR"],
    ["pnpm-connection", "ERR_PNPM_FETCH_504"],
    [
      "pnpm-connection",
      "[ERR_PNPM_FETCH_503] GET https://registry.example.invalid/example-package",
    ],
    ["git-remote-transient", "error: RPC failed; curl 56 Recv failure: Connection reset by peer"],
  ] as const;
  for (const [signature, line] of cases) {
    const result = classifyFailure({ complete: true, logs: [failedStep(line)] });
    assert.deepEqual(result.signatures, [signature], line);
  }
  for (const reason of ["read ECONNRESET", "connect ETIMEDOUT", "getaddrinfo EAI_AGAIN"]) {
    const log = fixture("pnpm-meta-reset").replace("socket hang up", reason);
    const result = classifyFailure({ complete: true, logs: [failedStep(log)] });
    assert.deepEqual(result.signatures, ["pnpm-connection"], reason);
  }
});

await test("ignores offline misses, retry warnings, client errors and unscoped errnos", () => {
  for (const output of [
    "Error: ERR_PNPM_META_FETCH_FAIL\nError: ERR_PNPM_OUTDATED_LOCKFILE",
    "ERR_PNPM_NO_OFFLINE_TARBALL: Failed to fetch tarball for example-package@1.502.0 from https://registry.example.invalid/example-package/-/example-package-1.502.0.tgz in offline mode: snapshot not present in local store",
    "Error: ERR_PNPM_TARBALL_HTTP_STATUS\n  ╰─▶ Tarball server returned HTTP 404 for https://registry.example.invalid/example-package/-/example-package-1.502.0.tgz",
    "Error: ERR_PNPM_FETCH_401",
    "Error: ERR_PNPM_FETCH_404",
    "[WARN] GET https://registry.example.invalid/example-package error (ERR_PNPM_FETCH_503). Will retry in 10 seconds. 2 retries left.",
    "fatal: unable to access 'https://example.invalid/repo/': The requested URL returned error: 403",
    "fatal: unable to access 'https://example.invalid/repo/': Unsupported version 1.502.0",
    "error: RPC failed; HTTP 404 curl 22 The requested URL returned error: 404",
    "HTTP 502 curl 22 The requested URL returned error: 502",
    "curl: (22) The requested URL returned error: 404",
    "curl: (60) SSL certificate problem: self-signed certificate",
    "curl: (35) OpenSSL SSL_connect: wrong version number",
    "test diagnostic: read ECONNRESET",
  ]) {
    const result = classifyFailure({ complete: true, logs: [failedStep(output)] });
    assert.equal(result.classification, "functional-defect", output);
    assert.deepEqual(result.signatures, [], output);
  }
});

const curlSmokeFailures = [
  ["HTTP 500", "curl: (22) The requested URL returned error: 500"],
  ["HTTP 502", "curl: (22) The requested URL returned error: 502"],
  ["connection reset", fixture("curl-recv-reset").trimEnd()],
  ["TLS reset", fixture("curl-tls-reset").trimEnd()],
  ["timeout", "curl: (28) Operation timed out after 1001 milliseconds with 0 bytes received"],
] as const;

for (const [reason, output] of curlSmokeFailures) {
  await test(`keeps a curl smoke test's ${reason} failure functional by default`, () => {
    const name = "Run ./scripts/smoke.sh";
    const log =
      `2026-01-01T00:00:00Z ##[group]${name}\n##[endgroup]\n` +
      `${output}\nProcess completed with exit code 1.\nCleaning up orphan processes\n`;
    const result = classifyFailure({
      complete: true,
      logs: [log],
      jobSteps: [
        [
          {
            name,
            number: 1,
            status: "completed",
            conclusion: "failure",
            started_at: "2026-01-01T00:00:00Z",
            completed_at: "2026-01-01T00:00:01Z",
          },
        ],
      ],
    });
    assert.equal(result.classification, "functional-defect");
    assert.deepEqual(result.signatures, []);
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

await test("log-only samples cannot ignore a final step with no conclusion marker", () => {
  const log =
    failedStep("npm error code ECONNRESET") +
    "##[group]Run tests\n##[endgroup]\nAssertionError: wrong result\n";
  assert.equal(
    classifyFailure({ complete: true, logs: [log] }).classification,
    "functional-defect",
  );
});
