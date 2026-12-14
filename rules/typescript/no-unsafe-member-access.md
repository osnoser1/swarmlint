---
id: typescript/no-unsafe-member-access
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent reads a property from an any value and assumes that an unverified object has the expected shape.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/no-unsafe-member-access": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

Enable all five `typescript/no-unsafe-*` rules as a set.

## Message contract

Name the property and receiver. Narrow the receiver with a schema parser or type guard before accessing the member.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-unsafe-member-access). [Engine migration and remeasurement](https://github.com/swarm-ax/agent-orchestration/issues/737). A sibling repo uses the full family at error severity in its renderer.

## Cost

Oxlint 1.97.0 reported 162 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The snapshot still contained untyped `.mjs` tooling, which inflated or skewed type-aware results. Remeasure the TS-only scope after migration before enabling the rule and fix the findings outright.

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise absent, malformed, and valid property values at the boundary. Assert each resulting behavior instead of relying on a cast.
