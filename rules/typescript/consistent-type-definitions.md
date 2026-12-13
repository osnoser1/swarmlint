---
id: typescript/consistent-type-definitions
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent can change declaration semantics by choosing an interface where reopening the declaration was unintended.

## Configuration

Set `"typescript/consistent-type-definitions": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Select `type` or `interface` based on the contract's union, extension, or declaration-merging needs.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/consistent-type-definitions). [AxonBuild's field guidance](https://axonbuild.com/blog/linters/) describes suggestion and layout diagnostics consuming agent turns.

## Cost

Oxlint 1.97.0 reported 5 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Leave the generic gate disabled. Apply repository-specific constraints where the behavior or dependency needs protection.
