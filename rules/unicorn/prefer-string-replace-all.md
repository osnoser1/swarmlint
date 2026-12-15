---
id: unicorn/prefer-string-replace-all
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent uses a global regex to replace a literal string and makes the treatment of metacharacters and repeated matches harder to see.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error"
}
```

## Message contract

Name the replacement call. Use `replaceAll(literal, replacement)` when all literal matches are intended, or use a global regex with `replaceAll` when a pattern is required.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/unicorn/prefer-string-replace-all). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. Two sibling repos enforce the same check. Review the replacement contract when moving between literal and regex searches.

The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 0 diagnostics when a sibling repo enabled the rule, 16 in another sibling repo, and 13 in a third.

## Exceptions

Preserve single-match replacements when required by the API. Keep regex search semantics for genuine patterns.

## Bypass

Test inputs with multiple matches, no matches and literal metacharacters. Replacing only the first occurrence or removing the transformation must fail.
