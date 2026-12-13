---
id: eslint/no-shadow
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent creates a local binding whose name hides a dependency or value used by the surrounding code.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"eslint/no-shadow": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name both declarations. Rename the inner binding to describe its distinct role, or use the existing binding.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-shadow).

A sibling repo enforces this rule. [t3code's configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts) disabled it, so verify whether familiar local bindings would create noise in the adopter.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.079 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
