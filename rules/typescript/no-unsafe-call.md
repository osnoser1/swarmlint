---
id: typescript/no-unsafe-call
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent invokes an any value that may lack the expected callable contract.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/no-unsafe-call": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

Enable all five `typescript/no-unsafe-*` rules as a set.

## Message contract

Name the call target. Use a typed dependency or validate that the input satisfies the required callable contract before calling it.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-unsafe-call). [Engine migration and remeasurement](https://github.com/swarm-ax/agent-orchestration/issues/737). A sibling repo uses the full family at error severity in its renderer.

## Cost

Oxlint 1.97.0 reported 34 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The snapshot still contained untyped `.mjs` tooling, which inflated or skewed type-aware results. Remeasure the TS-only scope after migration before enabling the rule and fix the findings outright.

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise an input with a non-callable value and one with a valid dependency. Both checks distinguish validation from a cast or a deleted call.
