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

Set `"typescript/no-explicit-any": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the annotation. Use the actual contract type, or accept `unknown` at an untrusted boundary and narrow it before use.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-explicit-any). [An empirical study of agent-written code](https://arxiv.org/abs/2602.17955) reports that agents use `any` nine times as often as human contributors.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
