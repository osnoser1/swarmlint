---
id: eslint/no-empty
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent wraps a failure in an empty catch and lets tests continue without verifying what happened.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "allowEmptyCatch": false
    }
  ]
}
```

Set `"eslint/no-empty": ["error", {"allowEmptyCatch": false}]` under `rules` in `.oxlintrc.json`.

## Message contract

Identify the empty block. Remove dead control flow, handle the expected error, or rethrow it. Explain any intentionally empty block inside the block.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-empty).

[An evaluation of swallowed-error repairs](https://arxiv.org/abs/2612.02421) found that agents removed the warning while leaving the documented error swallowed in 9.7–51.5% of the real-code traps. Keep executable contract tests on critical rejection and error paths.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.006 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

An intentionally empty block needs a precise explanation. Exercise the error path with a contract test when the result matters.
