---
id: node/no-sync
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent can block a request loop by using a synchronous Node API in a hot path.

## Configuration

Set `"node/no-sync": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Use the promise-based API in concurrent request paths. Keep deliberate synchronous startup or CLI operations where they fit.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/node/no-sync). [AxonBuild's field guidance](https://axonbuild.com/blog/linters/) describes suggestion and layout diagnostics consuming agent turns.

## Cost

Oxlint 1.97.0 reported 82 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Leave the generic gate disabled. Apply repository-specific constraints where the behavior or dependency needs protection.
