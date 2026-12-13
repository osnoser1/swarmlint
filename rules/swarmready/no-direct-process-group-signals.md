---
id: swarmready/no-direct-process-group-signals
kind: lint
verdict: adopt
applies-to: [typescript, node]
blocking: true
status: planned
---

## Agent failure it prevents

An agent signals a process group outside the component that tracks its children and owns teardown.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-direct-process-group-signals` to `error` in Node tooling outside the approved process-group owner. The sibling's syntax guard catches direct calls such as `process.kill(-pid, signal)`.

## Message contract

Name the direct group signal and the approved wrapper. Use the repository's `signalGroup` function so vanished groups and cleanup failures follow the owner policy.

## Evidence

A sibling repo migrated two services to a single `signalGroup` implementation in PR #585, then extended the guard to Node defaults and migration overrides in commit `c1613098cc`. The owner handles vanished groups consistently and reports unexpected failures.

## Cost

Applying the sibling's selector to the 2 source files changed by PR #585 reported 2 violations before the migration and 0 afterward. The scan excluded test fixtures and the dedicated signaling owner. Runtime: not measured.

## Exceptions

The process-group owner may signal the group directly. A positive-PID liveness probe such as `process.kill(pid, 0)` remains outside this rule.
