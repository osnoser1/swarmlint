---
id: typescript/consistent-type-exports
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent re-exports a type as a value and inadvertently introduces a runtime dependency across module boundaries.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"typescript/consistent-type-exports": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the type-only export. Use `export type { Name }` or an inline `type` modifier in a mixed export.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/consistent-type-exports).

A sibling repo enables this rule alongside type-aware linting to declare type-only module boundaries.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Compile a type-only consumer and exercise runtime imports from the same module. Removing either part of the public surface must fail its consumer.
