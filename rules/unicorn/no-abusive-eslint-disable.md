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

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/unicorn/no-abusive-eslint-disable). [Oxlint inline disable comments](https://oxc.rs/docs/guide/usage/linter/ignore-comments.html). [t3code's cleanup](https://github.com/pingdotgg/t3code/pull/53486) illustrates the cost of accumulated suppressions.

## Cost

The engine inventory found 0 existing disable directives at `92b121a`. A direct Oxlint 1.97.0 probe reported one diagnostic for each bare block form, `oxlint-disable` and `eslint-disable`.

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

A reviewed exception must name a specific non-policy rule and carry a reason. Oxlint 1.97.0 flagged both bare block spellings in a two-file probe.

## Bypass

Reintroduce a known violation beside the repaired directive and assert the rule still reports. Changing rule severity must fail the probe too.
