---
id: import/no-cycle
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

Agents working on related modules add edges in both directions. Runtime initialization then depends on import order.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error"
}
```

Include `"import"` in `plugins`.

## Message contract

Name the import and show the cycle. Move shared contracts into a leaf module or take the dependency through an existing interface so edges point one way.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-cycle). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. Two sibling repos also enforce this rule. One checks new edges separately in value and value-plus-type dependency graphs.

A sibling repo's later import-graph audit (PR #1714) counted 4 cyclic components (strongly connected groups of modules) in the value-import graph while this rule reported 0; it did not count individual cycles. The cause of the difference was not verified. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 0 diagnostics in every sibling snapshot.

## Exceptions

Resolve the edge structurally. For a type-only cycle, use explicit type imports where appropriate and follow the workspace's rules for its type graph.

## Bypass

Check the configured graph after moving an import behind a helper. Run a cold-start test of the affected entrypoints to detect cycle-induced initialization failures.
