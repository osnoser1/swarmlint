---
id: unicorn/prefer-node-protocol
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent writes a bare built-in specifier that is easy to mistake for a package dependency.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"unicorn/prefer-node-protocol": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the built-in. Use the `node:` form, such as `node:fs`.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/unicorn/prefer-node-protocol). [The engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. Two sibling repos also enforce this check.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The updated `--debug timings` profile recorded 0.096 ms for this rule. The base profile recorded 0.053 ms.

## Exceptions

If a loader cannot resolve the protocol, restrict the exception to the compatibility entrypoint.
