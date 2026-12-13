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

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/complexity). [Engine policy decision](https://github.com/osnoser1/agent-orchestration/issues/729) counts an entire switch as one branch, supporting exhaustive switches.

## Cost

Oxlint 1.97.0 reported 7 diagnostics at 20 with the classic variant at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). A repeat probe on the same snapshot also found 7 with the modified option. [The follow-up](https://github.com/osnoser1/agent-orchestration/issues/729) describes eight function-limit findings across modified complexity and max-statements together. `--debug timings` recorded 0.123 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Refactor current violations before activation. If the tool provides headroom notices near the limit, keep them advisory and reserve exit 1 for a breach.
