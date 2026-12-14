---
id: unicorn/prefer-string-replace-all
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent uses a global regex to replace a literal string and makes the treatment of metacharacters and repeated matches harder to see.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"unicorn/prefer-string-replace-all": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the replacement call. Use `replaceAll(literal, replacement)` when all literal matches are intended, or use a global regex with `replaceAll` when a pattern is required.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/unicorn/prefer-string-replace-all). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. Two sibling repos enforce the same check. Review the replacement contract when moving between literal and regex searches.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Preserve single-match replacements when required by the API. Keep regex search semantics for genuine patterns.

## Bypass

Test inputs with multiple matches, no matches and literal metacharacters. Replacing only the first occurrence or removing the transformation must fail.
