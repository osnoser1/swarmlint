---
id: swarmready/no-unit-child-processes
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
status: planned
---

## Agent failure it prevents

An agent starts an external process in a unit test, making the test depend on executable availability, teardown, or host scheduling.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-unit-child-processes` to `error`. Apply to unit tests and test helpers that execute external processes. Keep explicit process contract tests in the process-test lane.

## Message contract

Name the process call. Inject a process adapter and assert against a fake, or move the external contract to a dedicated `*.process.test.ts` test.

## Evidence

[Engine test-timing plugin](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) includes this check. [t3code's integration test guidance](https://github.com/pingdotgg/t3code/pull/53201) shows how to cover real process behavior in a dedicated harness.

## Cost

The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. Lint runtime delta: not measured.

## Exceptions

Tests that specifically validate the process contract belong in the process lane and must own cleanup.
