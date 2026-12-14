---
id: eslint/max-params
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent expands a positional API until adjacent arguments of the same type are easy to swap.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 4
    }
  ]
}
```

Set `"eslint/max-params": ["error", {"max": 4}]` under `rules` in `.oxlintrc.json`.

## Message contract

Name the function and parameter count. Group related inputs into a typed options object or extract a separate operation until there are at most four parameters.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-params). [Engine hand-fix inventory](https://github.com/swarm-ax/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 1 diagnostic at a maximum of 4 parameters at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Call the refactored function with a different value for each option and verify every value still affects the intended outcome.
