---
id: import/no-mutable-exports
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent exports a reassignable binding and introduces timing-dependent shared state across consumers.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"import/no-mutable-exports": "error"` under `rules` in `.oxlintrc.json`. Include `"import"` in `plugins`.

## Message contract

Name the mutable export. Export a constant or expose named read and update operations that own the state.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-mutable-exports).

A sibling repo enables this rule at error severity in its shared lint configuration.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Test state transitions through the explicit owner API. Freezing or deleting a required update must fail the consumer behavior test.
