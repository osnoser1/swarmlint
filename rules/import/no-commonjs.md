---
id: import/no-commonjs
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent introduces a CommonJS import or export into an ESM package and changes how dependencies are resolved or initialized.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"import/no-commonjs": "error"` under `rules` in `.oxlintrc.json`. Include `"import"` in `plugins`.

## Message contract

Name the CommonJS construct. Use ESM `import` or `export`. Use a dynamic `import()` at a genuine lazy load boundary.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-commonjs). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. A sibling repo also enforces it with conditional require disabled.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Keep unavoidable CommonJS integration in an adapter with an explicitly scoped override and an interoperability test.

## Bypass

Run imports against the built distribution, including any documented compatibility entrypoint, after changing module syntax.
