---
id: eslint/eqeqeq
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent relies on implicit coercion across a module boundary and silently accepts inputs with an unexpected representation.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"eslint/eqeqeq": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the coercive comparison. Normalize the operand explicitly or use `===` or `!==` with the intended type.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/eqeqeq).

Two sibling repos enforce strict equality. One permits loose comparisons specifically against null to test for both null and undefined.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise equal values with distinct representations and unequal values of the accepted type. This catches casts or deleted comparisons that change the accepted inputs.
