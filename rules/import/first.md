---
id: import/first
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent appends a static import below executable code where readers can mistake its initialization order.

## Configuration

Keep `"import/first": "off"` under `rules` in `.oxlintrc.json`. Include `"import"` in `plugins`.

## Message contract

Name the misplaced declaration. Move it into the leading import block, preserving the order of side-effect imports.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/first).

The engine inventory measured no violations. Import placement is a style convention. Preserve deliberate side-effect ordering when moving declarations.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.016 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
