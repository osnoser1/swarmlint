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

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.009 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
