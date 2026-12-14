---
id: eslint/max-statements
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent adds sequential steps to a function whose state transitions are already difficult to keep in view.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 75
    }
  ]
}
```

Set `"eslint/max-statements": ["error", {"max": 75}]` under `rules` in `.oxlintrc.json`.

## Message contract

Name the function, statement count and limit. Extract a coherent step into a named helper until each function has at most 75 statements.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-statements). [Engine size-limit rollout](https://github.com/swarm-ax/agent-orchestration/pull/730).

## Cost

Oxlint 1.97.0 reported 1 diagnostic at 75 statements at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise the original side effects and failure paths after extraction. A test should fail if a required statement was simply erased.
