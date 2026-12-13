---
id: swarmready/no-real-time-sleeps
kind: lint
verdict: adopt
applies-to: [typescript, tests]
blocking: true
status: planned
---

## Agent failure it prevents

An agent adds a fixed wait to a unit test, consuming CI wall time and still racing the awaited state.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-real-time-sleeps` to `error`. Apply to unit tests. Detect timer sleeps and promise timers, including aliases such as `scheduler.wait`. Treat clocks provided by the test framework as controlled only when the test actually advances them.

## Message contract

Name the wait. Advance a fake timer with the test runner or await a readiness promise that the tested code resolves.

## Evidence

[t3code's real-time wait rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-real-time-wait-in-tests.ts). [Engine test-timing rules and follow-ups](https://github.com/osnoser1/agent-orchestration/issues/716).

## Cost

The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Lint runtime delta: not measured.

## Exceptions

Run deliberate real-runtime checks in the integration lane; use a readiness condition even there where one exists.
