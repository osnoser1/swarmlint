---
id: typescript/no-import-type-side-effects
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent uses inline type-only import specifiers that can leave a runtime import behind under verbatim module syntax.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error"
}
```

## Message contract

Name the import. Move all type-only specifiers into an `import type` declaration. Write an explicit side-effect import if module initialization is intentional.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-import-type-side-effects).

A sibling repo enables this rule alongside explicit type exports, so imports that exist solely for types do not retain a runtime dependency.

The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 0 diagnostics when a sibling repo enabled the rule, 39 in another sibling repo, and 8 in a third.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Type-check the imported types and verify required initialization through an explicit side-effect import and its runtime test.
