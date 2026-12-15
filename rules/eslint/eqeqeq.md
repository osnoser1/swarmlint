---
id: eslint/eqeqeq
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent relies on implicit coercion across a module boundary and silently accepts inputs with an unexpected representation.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error"
}
```

## Message contract

Name the coercive comparison. Normalize the operand explicitly or use `===` or `!==` with the intended type.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/eqeqeq).

Two sibling repos enforce strict equality. One permits loose comparisons specifically against null to test for both null and undefined.

Enabling it in a sibling repo (PR #42) changed 1 numeric comparison without a behavior change. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

With the catalog setting, Oxlint 1.97.0 reported 34 diagnostics in a sibling repo that exempts null comparisons.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise equal values with distinct representations and unequal values of the accepted type. This catches casts or deleted comparisons that change the accepted inputs.
