---
id: eslint/max-nested-callbacks
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent nests callbacks until error handling and ownership of async work become hard to trace.

## Configuration

Set `"eslint/max-nested-callbacks": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the location, nesting depth and limit. Extract a named helper for a separable callback or flatten sequential promise handling.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-nested-callbacks).

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the default limit of 10 at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.013 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
