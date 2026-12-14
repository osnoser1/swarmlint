---
id: typescript/no-import-type-side-effects
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent uses inline type-only import specifiers that can leave a runtime import behind under verbatim module syntax.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"typescript/no-import-type-side-effects": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the import. Move all type-only specifiers into an `import type` declaration. Write an explicit side-effect import if module initialization is intentional.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-import-type-side-effects).

A sibling repo enables this rule alongside explicit type exports, so imports that exist solely for types do not retain a runtime dependency.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Type-check the imported types and verify required initialization through an explicit side-effect import and its runtime test.
