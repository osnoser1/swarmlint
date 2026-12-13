---
id: eslint/max-classes-per-file
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent puts unrelated classes in one file, causing edits to separate responsibilities to collide.

## Configuration

Set `"eslint/max-classes-per-file": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the file and extra class. Move the class into its own file and import it directly.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-classes-per-file).

## Cost

Oxlint 1.97.0 reported 0 diagnostics at the default limit of 1 at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
