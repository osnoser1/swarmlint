---
id: typescript/explicit-function-return-type
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent can accidentally alter a public function's inferred contract. Annotating every local function adds unrelated edits.

## Configuration

Set `"typescript/explicit-function-return-type": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Add a return type to the exported boundary using `typescript/explicit-module-boundary-types`. Let short internal helpers infer their types.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/explicit-function-return-type). [AxonBuild's field guidance](https://axonbuild.com/blog/linters/) describes suggestion and layout diagnostics consuming agent turns.

## Cost

Oxlint 1.97.0 reported 20 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Leave the generic gate disabled. Apply repository-specific constraints where the behavior or dependency needs protection.
