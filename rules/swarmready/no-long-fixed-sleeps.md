---
id: swarmready/no-long-fixed-sleeps
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

An agent inserts a large fixed delay in a real-runtime test, raising its CI cost while leaving the test vulnerable to still slower runs.

## Configuration

Load the `@osnoser1/swarmready` JS plugin and set `swarmready/no-long-fixed-sleeps` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Report statically resolved real timer delays of 1,000 ms or more, including in process and integration tests. Override the threshold with `["error", {"maxFixedSleepMs": 1500}]` or, when the option is absent, the compatibility variable `AO_TEST_MAX_FIXED_SLEEP_MS`. Use a positive finite number of milliseconds.

## Message contract

Name the sleep and duration. Await a completion signal or use bounded backoff with a deadline and a positive readiness predicate.

## Evidence

[Engine timing plugin](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) sets the default threshold. [t3code's real-time wait rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-real-time-wait-in-tests.ts) covers the broader unit-test case.

## Cost

A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 21 in the public t3code checkout (`9742513fc9`), and 5 in a sibling repo. In this repo, `oxlint --debug timings` measured 0.675 ms for 312 rule callbacks. Median `pnpm lint` across five runs rose from 0.64 s to 0.68 s with all eight rules enabled.

## Exceptions

A process, integration, end-to-end, or performance test of real timer behavior can place `// timing-exception: no-long-fixed-sleeps #1234 <reason>` on the line immediately before the wait. Each marker applies to the single call named by its rule and location.
