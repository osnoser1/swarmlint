---
id: import/no-cycle
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

Agents working on related modules add edges in both directions. Runtime initialization then depends on import order.

This rule is enabled according to its catalog verdict.

## Configuration

The generated preset for this verdict uses this setting.

```json oxlint
{
  "rule": "error"
}
```

Include `"import"` in `plugins`.

## Message contract

Name the import and show the cycle. Move shared contracts into a leaf module or take the dependency through an existing interface so edges point one way.

## Evidence

The [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) adjudicated 4 latent-risk sites and [0 false positives](https://github.com/swarm-ax/swarmready/issues/332#issuecomment-7755400099). The 4 sites belong to 2 value-import cycles (each cycle reports two sites), created by agents and fixed before merge. [Eight Node ESM loads](https://github.com/swarm-ax/swarmready/issues/332#issuecomment-7755175546) of those 2 cycles initialized successfully: no local failure was reproduced, so these were latent risks. TypeScript compilation and tests do not generally detect cycles. A [public incident](https://github.com/vitejs/vite/discussions/9686#discussioncomment-11570618) documents mutually importing configuration and route modules failing at production initialization; extracting shared data resolved it.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-cycle). [The engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) explicitly enforces it. Two sibling repos also enforce this rule. One checks new edges separately in value and value-plus-type dependency graphs.

A sibling repo's later import-graph audit (PR #1714) counted 4 cyclic components (strongly connected groups of modules) in the value-import graph while this rule reported 0; it did not count individual cycles. The cause of the difference was not verified. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

One known false positive: Oxlint 1.97.0 reports two modules that re-export each other's types with `export type * from`, although TypeScript erases those re-exports and the emitted JavaScript has no cycle; `ignoreTypes: true` does not suppress it ([#352](https://github.com/swarm-ax/swarmready/issues/352)). Rewriting them as `export type { Name } from` passes and emits identical JavaScript.

## Cost

[Agent repair cost](https://github.com/swarm-ax/swarmready/issues/332#issuecomment-7755400099), measured in the agent traces from the first diagnostic to the first lint run without it: one fix cleared 2 reports in 1 tool call and 1 model turn (0.5 calls and 0.5 turns per report); the other cleared 2 reports in 6 tool calls and 3 model turns (3 calls and 1.5 turns per report). Both fixes moved shared helpers into a third module.

Oxlint 1.97.0 reported 0 diagnostics with the rule already enabled at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

In three sibling repos with approximately 3,800, 4,000, and 26,000 TypeScript files, three isolated Oxlint 1.97.0 runs per setting gave median wall times of 244 vs 248 ms, 340 vs 338 ms, and 868 vs 865 ms for `import/no-cycle` vs `eqeqeq` alone, respectively: differences within noise. The first two repos had 0 reports; the largest had 90, mostly in vendored code.

The [paired benchmark](../../research/rule-timing.md) ran on `ef3b3f635ef7bcf90dc2353087b264783c47fdf6` ([PR #364](https://github.com/swarm-ax/swarmready/pull/364)) with Oxlint 1.97.0 and Node 26.15.0. Both commands used 9 pairs over 149 files, adding one rule to the same [zero-rule control configuration](../../research/isolated-rule-timing.json). All sides produced 0 diagnostics.

| Rule enabled in isolation | Control median | Enabled median | Paired median and range         |
| ------------------------- | -------------: | -------------: | ------------------------------- |
| `import/no-cycle`         |      47.551 ms |      48.267 ms | +1.059 ms (−2.389 to +4.640 ms) |
| `eslint/eqeqeq`           |      48.603 ms |      49.533 ms | +0.513 ms (−2.764 to +3.474 ms) |

Both ranges cross zero. The enabled medians come from separate runs.

```sh
pnpm --silent research:rule-timing import/no-cycle --config research/isolated-rule-timing.json --pairs 9
pnpm --silent research:rule-timing eslint/eqeqeq --config research/isolated-rule-timing.json --pairs 9
```

The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

The sibling snapshot counts above include a larger repository beyond the earlier snapshot set.

## Exceptions

Resolve the edge structurally. For a type-only cycle, use explicit type imports where appropriate and follow the workspace's rules for its type graph. For reciprocal `export type * from` re-exports, list the names: `export type { Name } from`.

## Bypass

Check the configured graph after moving an import behind a helper. Run a cold-start test of the affected entrypoints to detect cycle-induced initialization failures.
