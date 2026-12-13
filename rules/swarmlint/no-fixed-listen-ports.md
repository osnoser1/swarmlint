---
id: swarmlint/no-fixed-listen-ports
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
status: planned
---

## Agent failure it prevents

Agents running the same integration tests on a shared host collide on a fixed TCP port.

## Configuration

Load the planned `swarmlint` JS plugin and set `swarmlint/no-fixed-listen-ports` to `error`. Apply in test and fixture listeners. Resolve compile-time constants and string forms of fixed TCP ports.

## Message contract

Name the fixed port. Call `server.listen(0)`, await the listening event, and read the assigned port from `server.address()`.

## Evidence

A sibling repo enforces ephemeral listeners in PR #815. [Engine test-timing rules and follow-ups](https://github.com/osnoser1/agent-orchestration/issues/716) records additional cases involving constants and strings.

## Cost

The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Lint runtime delta: not measured.

## Exceptions

A fixture that tests a fixed-port contract needs an isolated network namespace or a dedicated serial lane and a documented reason.
