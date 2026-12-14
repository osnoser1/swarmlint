---
id: eslint/no-param-reassign
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent reassigns an argument and makes it hard to reason about the original input while editing the rest of the function.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "props": false
    }
  ]
}
```

Set `"eslint/no-param-reassign": ["error", {"props": false}]` under `rules` in `.oxlintrc.json`.

## Message contract

Name the reassigned parameter. Assign the derived value to a named local variable or return the transformed result.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-param-reassign). [Engine hand-fix inventory](https://github.com/swarm-ax/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 2 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise the changed value and the caller's original object separately. Check the required mutation when mutation is the function's explicit contract.
