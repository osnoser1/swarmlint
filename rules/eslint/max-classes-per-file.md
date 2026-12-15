---
id: eslint/max-classes-per-file
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent puts unrelated classes in one file, causing edits to separate responsibilities to collide.

## Configuration

Keep `"eslint/max-classes-per-file": "off"` under `rules` in `.oxlintrc.json`. The measurement used `"error"` with the default maximum of one class.

## Message contract

Name the file and extra class. Move the class into its own file and import it directly.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-classes-per-file).

A sibling repo reports files with more than one class as advisory findings. The available inventory records zero engine findings at that limit and no incident attributable to class count.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at the default limit of 1 at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Enabling only this rule gave a 131 ms median versus 134 ms for the base config over 11 interleaved runs. The engine emitted no per-rule timing row for it. Measurements used Oxlint 1.97.0 with `--type-aware --debug timings` on `92b121a`. Run-to-run variation exceeds these differences. This repository's `--debug timings` table has no row for it either, so only the aggregate comparison applies.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
