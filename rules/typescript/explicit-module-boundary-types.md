---
id: typescript/explicit-module-boundary-types
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent changes an exported function's inferred return type under a concurrent caller.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"typescript/explicit-module-boundary-types": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the exported function. Add its public parameter and return types using the existing contract, or update both the contract and callers when an API change is intended.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/explicit-module-boundary-types). [Engine hand-fix inventory](https://github.com/swarm-ax/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 3 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Type-check representative consumers of the exported function against its intended parameter and return types. Widening to an unchecked type must fail negative type cases.
