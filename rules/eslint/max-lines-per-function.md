---
id: eslint/max-lines-per-function
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

A single long function mixes responsibilities and forces each agent editing it to read unrelated logic.

## Configuration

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

Set `"eslint/max-lines-per-function": ["error", {"max": 80, "skipBlankLines": true, "skipComments": true}]` under `rules` in `.oxlintrc.json`.

The Swarmready presets use a blocking limit of 80 counted lines, excluding blanks and comments. The engine's separate policy discussion does not set the Swarmready threshold. Measure adopter findings before changing the limit.

## Message contract

Name the function, counted lines and limit. Extract a unit with a distinct responsibility until it fits within 80 counted lines.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-lines-per-function). [Engine function-limit policy](https://github.com/swarm-ax/agent-orchestration/issues/729) also caps complexity and statements.

## Cost

Oxlint 1.97.0 reported 5 diagnostics at 80 lines with comments and blank lines excluded at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

Use a targeted path override for generated code. In a legacy tree, apply the per-file fragment policy only when fixing every existing violation up front is impractical.

### Bypass

Run the existing behavior tests against the extracted units and original entrypoint. Removing behavior can bring the count below 80 while breaking the contract. Review changes to rule options or lint file scope alongside refactors.
