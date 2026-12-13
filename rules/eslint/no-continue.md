---
id: eslint/no-continue
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An early continue can make a later loop step easy to miss, while in many loops it is a readable guard clause.

## Configuration

Set `"eslint/no-continue": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Use a guard clause when it clarifies the loop, and extract or name the filter when the condition becomes complex.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-continue). [AxonBuild's field guidance](https://axonbuild.com/blog/linters/) describes suggestion and layout diagnostics consuming agent turns.

## Cost

Oxlint 1.97.0 reported 35 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Leave the generic gate disabled. Apply repository-specific constraints where the behavior or dependency needs protection.
