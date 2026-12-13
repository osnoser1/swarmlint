---
id: swarmready/no-file-handoff-by-existence
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

An agent uses a file's presence as a readiness signal and a concurrent reader observes it before the writer has finished.

## Configuration

Load the `@osnoser1/swarmready` JS plugin and set `swarmready/no-file-handoff-by-existence` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Apply to tests that coordinate subprocesses or asynchronous work. The rule recognizes filesystem existence and access checks in loop conditions, retry loops that break on readiness, and callbacks to `waitFor`, `waitUntil`, and `poll`.

## Message contract

Name the existence poll. Await a readiness message from the writer on IPC or publish the complete artifact with an atomic rename and await the writer's completion.

## Evidence

[Engine scope and false-positive inventory](https://github.com/osnoser1/agent-orchestration/issues/716). A sibling repo ported a matching test rule in PR #815.

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 2 in the public t3code checkout (`9742513fc9`), and 23 in a sibling repo. In this repo, `oxlint --debug timings` measured 10.088 ms for 312 rule callbacks. Median `pnpm lint` across five runs rose from 0.64 s to 0.68 s with all eight rules enabled.

## Exceptions

Assertions after the producer completes and ordinary iteration over different files are allowed.
