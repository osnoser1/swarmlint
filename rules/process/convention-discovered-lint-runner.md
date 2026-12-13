---
id: process/convention-discovered-lint-runner
kind: check
verdict: adopt
applies-to: [any]
blocking: true
---

## Agent failure it prevents

Agents adding independent checks repeatedly modify the same package-script command chain.

## Configuration

Expose one lint entrypoint such as `node tooling/lint.ts`. Discover one check module per file under `tooling/lint-checks/`, sorted by path. Propagate check failures and distinguish advisory findings from blocking violations.

## Message contract

Name the check and its module. Add its implementation under `tooling/lint-checks/` and verify registration by running `node tooling/lint.ts`.

## Evidence

[The engine lint runner proposal](https://github.com/swarm-ax/agent-orchestration/issues/739) records the growth of the command chain. A sibling repo's shared baseline caused 6 of 10 recent merge-queue conflict ejections (PR #814, commit `684199e689`).

## Cost

The engine script reached six commands in [PR #730](https://github.com/swarm-ax/agent-orchestration/pull/730). The new runner's discovery time is unmeasured. Lint runtime delta: not measured.

## Exceptions

Keep prerequisites in the check that owns them. A required check that cannot run should report the setup command and fail.
