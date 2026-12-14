---
id: eslint/max-lines-per-function
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

A rigid limit of 80 code lines can force agents to split cohesive code without removing a shared edit point. Use nesting and complexity as review signals or optional advisory feedback on changed functions.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 80,
      "skipBlankLines": true,
      "skipComments": true
    }
  ]
}
```

## Message contract

When enabled, name the location, observed value and limit. Recommend a cohesive extraction that preserves behavior, or a focused review of the changed code.

## Evidence

The t3code replay found a size-adjusted pair odds ratio of 1.14; 6,641 diagnostics did not establish a conflict benefit. No threshold for this rule was validated. See the [size and structure study](../../research/size-structure-rules-agent-evidence.md).

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-lines-per-function). [Engine function-limit policy](https://github.com/swarm-ax/agent-orchestration/issues/729) also caps complexity and statements.

## Cost

Five paired, alternating Oxlint 1.97.0 runs over 7,752 t3code files measured an isolated median delta of 55.4 ms; negative values are measurement noise, not demonstrated savings. Diagnostics add one message per finding; forced splits add review and concurrent-edit friction.

Oxlint 1.97.0 reported 5 diagnostics at 80 lines with comments and blank lines excluded at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

If opting in, scope the rule to code where local evidence supports it. Exclude generated code and retain a reason for each suppression.

## Bypass

Keep behavior tests for extracted code and its existing entrypoints; deleting behavior or compressing code to meet a limit defeats the signal.
