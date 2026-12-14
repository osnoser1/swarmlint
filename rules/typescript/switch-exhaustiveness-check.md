---
id: typescript/switch-exhaustiveness-check
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent adds a union member and leaves a switch in a different module without behavior for it.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/switch-exhaustiveness-check": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

Retain the default `requireDefaultForNonUnion: false`. Measure the stricter option separately before changing it.

## Message contract

Name the uncovered members. Add a case for each and keep the discriminated union so future additions remain visible.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/switch-exhaustiveness-check).

Two sibling repos enable this rule. [The engine policy discussion](https://github.com/swarm-ax/agent-orchestration/issues/729) adopted modified complexity specifically so exhaustive switches stay practical.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with default options at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Add a union variant in a negative compile probe and require a diagnostic. A default branch that silently absorbs the new case must fail an exhaustiveness or behavior test.
