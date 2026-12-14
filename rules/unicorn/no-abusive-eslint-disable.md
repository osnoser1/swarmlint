---
id: unicorn/no-abusive-eslint-disable
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent adds an unnamed disable directive that masks unrelated diagnostics throughout a file.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"unicorn/no-abusive-eslint-disable": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Locate the broad directive. Fix the underlying findings or name the permitted rule with a minimal `disable-next-line` and a reason.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/unicorn/no-abusive-eslint-disable). [Oxlint inline disable comments](https://oxc.rs/docs/guide/usage/linter/ignore-comments.html). [t3code's cleanup](https://github.com/pingdotgg/t3code/pull/53486) illustrates the cost of accumulated suppressions. [Agent-orchestration #740](https://github.com/swarm-ax/agent-orchestration/pull/740) verified that the native rule catches bare Oxlint blocks. [Swarmready #25](https://github.com/swarm-ax/swarmready/issues/25) documents a crash of `no-policy-suppression` in version 0.1.0 on a consumer’s bare ESLint block during adoption evaluation; the crash is fixed and the issue is closed.

## Cost

The engine inventory found 0 existing disable directives at `92b121a`. A direct Oxlint 1.97.0 probe reported one diagnostic for each bare block form, `oxlint-disable` and `eslint-disable`.

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

A reviewed exception must name a specific non-policy rule and carry a reason. Oxlint 1.97.0 flagged both bare block spellings in a two-file probe.

## Bypass

Reintroduce a known violation beside the repaired directive and assert the rule still reports. Changing rule severity must fail the probe too.
