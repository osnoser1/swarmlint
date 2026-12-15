---
id: swarmready/require-suppression-reason
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent suppresses a checker to get green CI and leaves future editors unable to tell why the exception was warranted.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "respectEslintDisableDirectives": false
  }
}
```

Load the [`@swarm-ax/swarmready` JS plugin](../../packages/swarmready/src/index.ts), set `swarmready/require-suppression-reason` to `error`, and set the required `options.respectEslintDisableDirectives` to `false` as in [the repository's Oxlint config](../../.oxlintrc.json). The rule requires a nonempty inline `-- <reason>` on `oxlint-disable*`, `eslint-disable*` and `@ts-expect-error` directives. It rejects directives that disable the reason check itself, including blanket disables. Pair it with unused-directive reporting and `swarmready/no-policy-suppression`.

## Message contract

For lint disable directives, anchor the report at end of file and include
`Directive at L:C.` in the message: a same-line directive pair could otherwise
suppress the report. For `@ts-expect-error`, point at the comment. Append `-- <reason>` to explain the blocked repair or remove the directive after fixing the code. For a blanket or self-disable, remove it or name only rules that permit suppression.

## Evidence

[t3code implementation](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/require-suppression-reason.ts) is the port target and also accepts an explanation on the preceding line. [Engine scope](https://github.com/swarm-ax/agent-orchestration/issues/738) specifies the inline format.

## Cost

[t3code's cleanup](https://github.com/pingdotgg/t3code/pull/53486) added reasons to 104 suppressions and removed 71 unused ones. Median callback time was 0.95 ms over 270 calls in this repository, across seven one-thread Oxlint 1.97.0 runs; see the [callback timing procedure](../../research/rule-callback-timings.md). Enabling both suppression rules and adding their source and fixtures changed median `pnpm lint` wall time from 0.49 s to 0.60 s over five runs each.

## Exceptions

Reasons explain permitted exceptions. Policy-rule suppressions remain blocked by `swarmready/no-policy-suppression`.

## Bypass

Lint fixtures with a missing reason and with a same-line disable pair; both
must report. Verify that removing a directive also repairs the guarded code,
using the underlying check and behavioral tests.
