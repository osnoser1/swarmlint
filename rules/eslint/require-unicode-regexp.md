---
id: eslint/require-unicode-regexp
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent writes a regular expression that splits Unicode code points or parses escapes differently from the intended input contract.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"eslint/require-unicode-regexp": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the regular expression. Use the `u` or `v` flag and adjust escapes or character classes as needed. Add a test with a representative supplementary character when matching such input.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/require-unicode-regexp). [The engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. A sibling repo also enforces it in the shared lint config.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The updated `--debug timings` profile recorded 0.054 ms for this rule. The base profile recorded 0.039 ms.

## Exceptions

Isolate regex written for a compatibility contract and verify equivalent behavior on real inputs before changing its flags.
