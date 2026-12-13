---
id: eslint/id-length
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An unclear short name can obscure ownership, while standard local names are often precise in context.

## Configuration

Set `"eslint/id-length": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Use a descriptive name for durable or shared state and keep conventional short names when the scope makes them clear.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/id-length). [AxonBuild's field guidance](https://axonbuild.com/blog/linters/) describes suggestion and layout diagnostics consuming agent turns.

## Cost

Oxlint 1.97.0 reported 22 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Leave the generic gate disabled. Apply repository-specific constraints where the behavior or dependency needs protection.
