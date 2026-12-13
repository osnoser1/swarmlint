---
id: swarmready/no-real-time-sleeps
kind: lint
verdict: adopt
applies-to: [typescript, tests]
blocking: true
---

## Agent failure it prevents

An agent adds a fixed wait to a unit test, consuming CI wall time and still racing the awaited state.

## Configuration

Load the `@osnoser1/swarmready` JS plugin and set `swarmready/no-real-time-sleeps` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Detect global and Node callback or promise timers, including aliased `scheduler.wait()` and `scheduler.yield()`. A global timer is controlled when its block sets up the matching Node, Vitest, or Jest mock, schedules the timer, and advances the mock in the next statement.

## Message contract

Name the wait. Advance a fake timer with the test runner or await a readiness promise that the tested code resolves.

## Evidence

[t3code's real-time wait rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-real-time-wait-in-tests.ts). [Engine test-timing rules and follow-ups](https://github.com/osnoser1/agent-orchestration/issues/716).

## Cost

A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 101 in the public t3code checkout (`9742513fc9`), and 22 in a sibling repo. In this repo, `oxlint --debug timings` measured 0.370 ms for 302 rule callbacks. Median `pnpm lint` across five runs rose from 0.64 s to 0.68 s with all eight rules enabled.

## Exceptions

Run deliberate real-runtime checks in a `*.process.test.ts`, `*.integration.test.ts`, `*.e2e.test.ts`, or `*.perf.test.ts` lane. Await a readiness condition whenever one is available.
