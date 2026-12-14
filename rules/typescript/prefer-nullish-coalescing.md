---
id: typescript/prefer-nullish-coalescing
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent uses a truthiness fallback and accidentally replaces a valid zero, empty string, or false value.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/prefer-nullish-coalescing": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the fallback. Use `??` when only null and undefined are absent, or explicitly test the falsy values the domain rejects.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/prefer-nullish-coalescing). [Engine migration and remeasurement](https://github.com/swarm-ax/agent-orchestration/issues/737).

## Cost

Oxlint 1.97.0 reported 2 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The snapshot still contained untyped `.mjs` tooling, which inflated or skewed type-aware results. Remeasure the TS-only scope after migration before enabling the rule and fix the findings outright.

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

If the contract intentionally rejects a falsy value, express that test explicitly.

## Bypass

Exercise missing values and legitimate zero, empty-string, and false values to preserve the intended fallback contract.
