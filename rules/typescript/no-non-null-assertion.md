---
id: typescript/no-non-null-assertion
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent asserts away a missing value and moves the resulting runtime failure into a consumer's path.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"typescript/no-non-null-assertion": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the asserted expression. Narrow with an explicit missing-value check or use a helper that returns a validated non-null value.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-non-null-assertion). [Engine hand-fix inventory](https://github.com/swarm-ax/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 4 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise both present and absent input. A substitute cast or an early return that drops a required error must fail the test.
