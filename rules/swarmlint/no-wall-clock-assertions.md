---
id: swarmlint/no-wall-clock-assertions
kind: lint
verdict: adopt
applies-to: [typescript, tests]
blocking: true
status: planned
---

## Agent failure it prevents

An agent checks elapsed wall time in a test and creates a failure when parallel work slows the host.

## Configuration

Load the planned `swarmlint` JS plugin and set `swarmlint/no-wall-clock-assertions` to `error`. Apply to automated tests. Resolve comparisons derived from timestamps through local bindings and cover the framework's assertion APIs.

## Message contract

Name the elapsed-time assertion. Inject a clock, advance mock timers, and assert the state or deterministic duration.

## Evidence

[t3code wall-clock rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-wall-clock-in-tests.ts). [Engine test-timing rules and follow-ups](https://github.com/osnoser1/agent-orchestration/issues/716).

## Cost

Engine review recorded a false negative for a timestamp difference stored in a local before comparison. The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Lint runtime delta: not measured.

## Exceptions

Record actual wall time only in a dedicated performance lane with its own calibration and thresholds.
