---
id: eslint/max-lines
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

Agents keep adding unrelated behaviors to the same large file, building a common merge-conflict surface.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 400,
      "skipBlankLines": false,
      "skipComments": false
    }
  ]
}
```

Set `"eslint/max-lines": ["error", {"max": 400, "skipBlankLines": false, "skipComments": false}]` under `rules` in `.oxlintrc.json`.

## Message contract

Print the path, line count and limit. Split the file at a responsibility boundary until each file is at most 400 lines.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-lines). [The engine's file-size check](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/max-lines.ts) used the same ceiling. A sibling repo applied 400 lines of code with different counting options (PR #814).

## Cost

Oxlint 1.97.0 reported 0 diagnostics at 400 lines at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Exclude generated or vendored files by path. Fix editable files before enabling the rule. If legacy debt cannot be fixed immediately, use the per-file baseline-fragment policy.

## Bypass

Verify imports and exercise each moved feature through its existing entrypoint. Deleting code solely to meet the line limit must fail a contract test.
