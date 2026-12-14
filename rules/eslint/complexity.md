---
id: eslint/complexity
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

Agents pile decisions into one function until no local test or review captures the full set of paths.

## Configuration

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

Set `"eslint/complexity": ["error", {"max": 20, "variant": "modified"}]` under `rules` in `.oxlintrc.json`.

## Message contract

Name the function, observed complexity and limit. Extract a named decision or use a data-driven dispatch until modified complexity is at most 20.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/complexity). [Engine policy decision](https://github.com/swarm-ax/agent-orchestration/issues/729) counts an entire switch as one branch, supporting exhaustive switches.

[Agent-orchestration #741](https://github.com/swarm-ax/agent-orchestration/pull/741) refactored seven functions under modified complexity 20 and 75 statements, matching 5,000 differential inputs. Warm hook medians remained within observed variation. These thresholds are measured local settings, not universal limits.

## Cost

Oxlint 1.97.0 reported 7 diagnostics at 20 with the classic variant at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). A repeat probe on the same snapshot also found 7 with the modified option. [The follow-up](https://github.com/swarm-ax/agent-orchestration/issues/729) describes eight function-limit findings across modified complexity and max-statements together.

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Refactor current violations before activation. If the tool provides headroom notices near the limit, keep them advisory and reserve exit 1 for a breach.

## Bypass

Keep behavioral coverage for every branch transferred into extracted functions. Include an input for each outcome so dropping a branch fails the suite.
