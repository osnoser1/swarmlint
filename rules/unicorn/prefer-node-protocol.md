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

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/unicorn/prefer-node-protocol). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. Two sibling repos also enforce this check.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

If a loader cannot resolve the protocol, restrict the exception to the compatibility entrypoint.

## Bypass

Import the built module in a clean Node process and exercise the built-in dependency paths. Removing the dependency use must fail that check.
