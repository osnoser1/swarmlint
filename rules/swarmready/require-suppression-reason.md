---
id: swarmready/require-suppression-reason
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
status: planned
---

## Agent failure it prevents

An agent suppresses a checker to get green CI and leaves future editors unable to tell why the exception was warranted.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/require-suppression-reason` to `error`. Inspect comments and parsed disable directives for `oxlint-disable*`, `eslint-disable*` and `@ts-expect-error`. Require a nonempty inline `-- <reason>` and pair this rule with unused-directive reporting.

## Message contract

Point at the directive. Append `-- <reason>` to explain the blocked repair or remove the directive after fixing the code.

## Evidence

[t3code implementation](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/require-suppression-reason.ts) is the port target and also accepts an explanation on the preceding line. [Engine scope](https://github.com/osnoser1/agent-orchestration/issues/738) specifies the inline format.

## Cost

[t3code's cleanup](https://github.com/pingdotgg/t3code/pull/53486) added reasons to 104 suppressions and removed 71 unused ones. Lint runtime delta: not measured.

## Exceptions

Reasons explain permitted exceptions. Policy-rule suppressions remain blocked by `swarmready/no-policy-suppression`.
