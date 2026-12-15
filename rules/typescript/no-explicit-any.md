---
id: typescript/no-explicit-any
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent erases an interface to make a local edit pass and transfers the unchecked values to other modules.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"typescript/no-explicit-any": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the annotation. Use the actual contract type, or accept `unknown` at an untrusted boundary and narrow it before use.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-explicit-any). [An empirical study of agent-written code](https://arxiv.org/abs/2602.17955) reports that agents use `any` nine times as often as human contributors.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Enabling only this rule gave a 133 ms median versus 134 ms for the base config over 11 interleaved runs. The engine emitted no per-rule timing row for it. Measurements used Oxlint 1.97.0 with `--type-aware --debug timings` on `92b121a`. Run-to-run variation exceeds these differences. This repository's `--debug timings` table has no row for it either, so only the aggregate comparison applies.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
