---
id: eslint/complexity
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

A rigid limit of modified complexity 20 can force agents to split cohesive code without removing a shared edit point. Use nesting and complexity as review signals or optional advisory feedback on changed functions.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 20,
      "variant": "modified"
    }
  ]
}
```

## Message contract

When enabled, name the location, observed value and limit. Recommend a cohesive extraction that preserves behavior, or a focused review of the changed code.

## Evidence

The t3code replay found a size-adjusted pair odds ratio of 1.31; advisory complexity feedback is evidence for a review signal, not a universal gate. No threshold for this rule was validated. See the [size and structure study](../../research/size-structure-rules-agent-evidence.md).

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/complexity). [Engine policy decision](https://github.com/swarm-ax/agent-orchestration/issues/729) counts an entire switch as one branch, supporting exhaustive switches.

[Agent-orchestration #741](https://github.com/swarm-ax/agent-orchestration/pull/741) refactored seven functions under modified complexity 20 and 75 statements, matching 5,000 differential inputs. Warm hook medians remained within observed variation. These thresholds are measured local settings, not universal limits.

## Cost

Five paired, alternating Oxlint 1.97.0 runs over 7,752 t3code files measured an isolated median delta of 13.7 ms; negative values are measurement noise, not demonstrated savings. Diagnostics add one message per finding; forced splits add review and concurrent-edit friction.

Oxlint 1.97.0 reported 7 diagnostics at 20 with the classic variant at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). A repeat probe on the same snapshot also found 7 with the modified option. [The follow-up](https://github.com/swarm-ax/agent-orchestration/issues/729) describes eight function-limit findings across modified complexity and max-statements together.

The engine overlay did not isolate this rule. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

If opting in, scope the rule to code where local evidence supports it. Exclude generated code and retain a reason for each suppression.

## Bypass

Keep behavior tests for extracted code and its existing entrypoints; deleting behavior or compressing code to meet a limit defeats the signal.
