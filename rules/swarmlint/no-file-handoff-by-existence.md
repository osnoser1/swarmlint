---
id: swarmlint/no-file-handoff-by-existence
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
status: planned
---

## Agent failure it prevents

An agent uses a file's presence as a readiness signal and a concurrent reader observes it before the writer has finished.

## Configuration

Load the planned `swarmlint` JS plugin and set `swarmlint/no-file-handoff-by-existence` to `error`. Apply to tests that coordinate subprocesses or asynchronous work. Detect polling on existence as a handoff. Cover false positive cases such as a single existence assertion or an ordinary file-iteration loop.

## Message contract

Name the existence poll. Await a readiness message from the writer on IPC or publish the complete artifact with an atomic rename and await the writer's completion.

## Evidence

[Engine scope and false-positive inventory](https://github.com/osnoser1/agent-orchestration/issues/716). A sibling repo ported a matching test rule in PR #815.

## Cost

The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Lint runtime delta: not measured.

## Exceptions

An assertion about whether an artifact exists after the producer completes is ordinary validation.
