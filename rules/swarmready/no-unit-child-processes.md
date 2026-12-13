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

Load the `@osnoser1/swarmready` JS plugin and set `swarmready/no-unit-child-processes` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Apply to unit tests and test helpers. Detect actual Node child-process calls through named, namespace, CommonJS, and dynamic import bindings, and the `Bun.spawn` and `Bun.spawnSync` APIs.

## Message contract

Name the process call. Inject a process adapter and assert against a fake, or move the external contract to a dedicated `*.process.test.ts` test.

## Evidence

[Engine test-timing plugin](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) includes this check. [t3code's integration test guidance](https://github.com/pingdotgg/t3code/pull/53201) shows how to cover real process behavior in a dedicated harness.

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 207 in the public t3code checkout (`9742513fc9`), and 233 in a sibling repo. In this repo, `oxlint --debug timings` measured 1.755 ms for 302 rule callbacks. Median `pnpm lint` across five runs rose from 0.64 s to 0.68 s with all eight rules enabled.

## Exceptions

Keep explicit process contracts in `*.process.test.ts` and own teardown. The rule also permits child-process calls in integration, end-to-end, and performance test files.
