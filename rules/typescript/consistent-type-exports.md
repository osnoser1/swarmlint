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

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.006 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
