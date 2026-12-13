---
id: eslint/no-console
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent can send incidental logging through a user-facing CLI output stream.

## Configuration

Set `"eslint/no-console": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Use the CLI output writer or `console.error` for intentional diagnostics, and use the application's logger for service telemetry.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-console). [AxonBuild's field guidance](https://axonbuild.com/blog/linters/) describes suggestion and layout diagnostics consuming agent turns.

## Cost

Oxlint 1.97.0 reported 20 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Leave the generic gate disabled. Apply repository-specific constraints where the behavior or dependency needs protection.
