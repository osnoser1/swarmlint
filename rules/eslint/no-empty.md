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

Identify the empty block. Handle an expected error or rethrow it according to the caller's contract. Explain any intentionally empty block inside the block.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-empty).

[A study of Python swallowed-error repairs](https://arxiv.org/abs/2612.02421) found that strict exception lint still accepted 50% of broken repairs. Executable witnesses reduced swallowed errors to 0–6% on units with witnesses. This supports pairing static lint with contract tests. The study did not evaluate Oxlint or this rule.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

An intentionally empty block needs a precise explanation. Exercise the error path with a contract test when the result matters.

## Bypass

A Node 26 TypeScript witness passed when a transfer propagated the sender's rejection, and failed when the catch logged and swallowed it even though Oxlint 1.97.0 reported zero `no-empty` findings. The same witness failed when the transfer implementation was deleted. Keep that kind of assertion independent of the catch body and exercise the success path too.

Exercise the original failure path with an executable contract test. Assert the documented error reaches the caller or the documented recovery takes place. An added statement, an altered catch condition, or removed handling can clear the lint diagnostic while changing the contract.
