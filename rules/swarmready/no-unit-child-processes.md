---
id: swarmready/no-unit-child-processes
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

An agent starts an external process in a unit test, making the test depend on executable availability, teardown, or host scheduling.

## Configuration

```json oxlint
{
  "rule": "error",
  "files": [
    "**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}",
    "**/{__fixtures__,fixtures,test-fixtures,test-helpers}/**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"
  ]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-unit-child-processes` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Apply to unit tests and test helpers. Detect actual Node child-process calls through named, namespace, CommonJS, and dynamic import bindings, and the `Bun.spawn` and `Bun.spawnSync` APIs. The rule also follows aliases created with `node:util`’s `promisify`.

Set `runtimeFilePattern` to a regular expression string in the rule options to match a custom runtime lane by file path. The default matches `.process`, `.integration`, `.e2e`, and `.perf` before `.test.*` or `.spec.*`.

## Message contract

Name the process call. Inject a process adapter and assert against a fake, or move the external contract to a dedicated `*.process.test.ts` test.

## Evidence

[Engine test-timing plugin](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) includes this check. [t3code's integration test guidance](https://github.com/pingdotgg/t3code/pull/53201) shows how to cover real process behavior in a dedicated harness. A sibling repo’s #502 traced most failures in 13 failed CI jobs to CPU contention timeouts and moved nine Node test files that launch browsers, Vitest or Playwright children, or long-lived adapters to the serial process lane.

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 119 in the public t3code checkout (`9742513fc9`, excluding `.repos/`), and 256 in a sibling repo. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

Keep explicit process contracts in `*.process.test.ts` and own teardown. The rule also permits child-process calls in integration, end-to-end, and performance test files.

### Limits

The rule recognizes the first callback parameter of a direct dynamic-import fulfillment handler. Arbitrary promise chains and parameters in callbacks passed through helpers are outside the check.

## Bypass

Moving child-process APIs to a direct `import("node:child_process").then(...)` callback still triggers the check. Inject a process adapter for unit tests or run the real process contract in a dedicated runtime lane.
