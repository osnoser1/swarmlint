---
id: swarmready/no-long-fixed-sleeps
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
status: planned
---

## Agent failure it prevents

An agent inserts a large fixed delay in a real-runtime test, raising its CI cost while leaving the test vulnerable to still slower runs.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-long-fixed-sleeps` to `error`. Detect fixed timer delays in runtime tests. The reference engine flags delays at or above 1,000 ms. Keep this rule useful in opt-in process tests where unit-test timer bans do not apply.

## Message contract

Name the sleep and duration. Await a completion signal or use bounded backoff with a deadline and a positive readiness predicate.

## Evidence

[Engine timing plugin](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) sets the default threshold. [t3code's real-time wait rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-real-time-wait-in-tests.ts) covers the broader unit-test case.

## Cost

The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Lint runtime delta: not measured.

## Exceptions

Permit a fixed delay only in a dedicated test of real timer or timeout behavior, with a documented reason.
