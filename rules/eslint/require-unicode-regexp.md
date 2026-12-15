---
id: eslint/require-unicode-regexp
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent writes a regular expression that splits Unicode code points or parses escapes differently from the intended input contract.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error"
}
```

## Message contract

Name the regular expression. Use the `u` or `v` flag and adjust escapes or character classes as needed. Add a test with a representative supplementary character when matching such input.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/require-unicode-regexp). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. A sibling repo also enforces it in the shared lint config.

The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Where the rule is not enabled, Oxlint 1.97.0 reported 2,472 diagnostics in one sibling repo, 384 in another, and 120 in a third. This is the largest adoption cost among the rules searched.

## Exceptions

Isolate regex written for a compatibility contract and verify equivalent behavior on real inputs before changing its flags.

## Bypass

Use representative Unicode and ASCII inputs to verify regex matches. Removing the expression or changing accepted inputs to clear lint must fail those tests.
