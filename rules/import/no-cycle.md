---
id: import/no-cycle
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

Agents working on related modules add edges in both directions. Runtime initialization then depends on import order.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"import/no-cycle": "error"` under `rules` in `.oxlintrc.json`. Include `"import"` in `plugins`.

## Message contract

Name the import and show the cycle. Move shared contracts into a leaf module or take the dependency through an existing interface so edges point one way.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-cycle). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. Two sibling repos also enforce this rule. One checks new edges separately in value and value-plus-type dependency graphs.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Resolve the edge structurally. For a type-only cycle, use explicit type imports where appropriate and follow the workspace's rules for its type graph.

## Bypass

Check the configured graph after moving an import behind a helper. Run a cold-start test of the affected entrypoints to detect cycle-induced initialization failures.
