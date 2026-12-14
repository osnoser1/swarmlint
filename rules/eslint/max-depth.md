---
id: eslint/max-depth
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent adds nested cases to an already complex function, making it difficult to tell which conditions guard a mutation.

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

Set `"eslint/max-depth": ["error", {"max": 4}]` under `rules` in `.oxlintrc.json`.

## Message contract

Name the location, depth and limit. Use guard clauses or extract a named operation until blocks are at most four levels deep.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-depth). [Engine hand-fix inventory](https://github.com/swarm-ax/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 8 diagnostics at depth 4, including 7 in the shell scanner at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise the deepest success and rejection paths after extraction. Dropping a condition or its body must fail a behavior test.
