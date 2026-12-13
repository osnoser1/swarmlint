---
id: swarmlint/no-direct-process-group-signals
kind: lint
verdict: discourage
applies-to: [typescript, node]
blocking: false
status: planned
---

## Agent failure it prevents

An agent signals a process group outside the component that tracks its children and owns teardown.

## Configuration

Load the planned `swarmlint` JS plugin and set `swarmlint/no-direct-process-group-signals` to `off`. Target direct process-group signals in Node tooling. Define the process-group owner and restrict its raw signaling API to that owner.

## Message contract

Name the direct group signal. Delegate it to the process owner that checks group identity and waits for teardown.

## Evidence

A sibling repo has positive and negative process-group probe cases (commit `c1613098cc`). [t3code's platform-access rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-global-process-runtime.ts) illustrates the adapter pattern for a separate process API.

## Cost

No comparable source violation count is available for the group-signal rule. Lint runtime delta: not measured.

## Exceptions

Apply only to code where the process-group owner provides the required operation. That owner can call the native API directly.
