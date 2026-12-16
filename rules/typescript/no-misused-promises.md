---
id: typescript/no-misused-promises
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent uses a promise directly as a condition, so the branch does not reflect its resolved value.

Consider this rule only when its additional checks address a documented need.

## Configuration

The previous opt-in preset used only the conditional check:

```json oxlint
{
  "rule": [
    "error",
    { "checksConditionals": true, "checksSpreads": false, "checksVoidReturn": false }
  ],
  "options": {
    "typeAware": true
  }
}
```

Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the promise used as a condition. Await it before testing its resolved value.

## Evidence

With only `checksConditionals` enabled, the [round-1 review of #339](https://github.com/swarm-ax/swarmready/issues/336#issuecomment-7755175082) found that `typescript/strict-boolean-expressions`, already in base, reported all 9 tested sites. The conditional check added no detection at those sites. The [reproduction study](https://github.com/swarm-ax/swarmready/issues/336#issuecomment-7755175082) found 1 true positive, also caught by TypeScript TS2801; its earlier false positive did not recur in Oxlint 1.94. With full default options, the [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) adjudicated 6 of 8 reports as false positives.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-misused-promises).

Two sibling repos enable this rule, with one disabling its void-return callback check. [A practitioner analysis of AI-written code](https://dev.to/pertrai1/i-analyzed-500-ai-coding-mistakes-and-built-an-eslint-plugin-to-catch-them-jme) illustrates a related async callback failure where awaiting inside a mapping callback leaves the resulting array of promises unobserved.

Enabling it in a sibling repo (PR #213) reported 14 async event handlers. The fixes wrapped them in `void` without changing rejection handling. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

The macOS trace report recorded 2 tool calls and 2 turns across 2 sites with measurable cost. The independent Linux replication reported a median of 1 turn for 1 site and 2 calls for 2 sites. The macOS report sums verified calls and turns; shared edits can contribute to more than one site.

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

The [paired benchmark](../../research/rule-timing.md) ran on `ef3b3f635ef7bcf90dc2353087b264783c47fdf6` ([PR #364](https://github.com/swarm-ax/swarmready/pull/364)) with Oxlint 1.97.0 and Node 26.15.0. Each comparison used 9 pairs over 149 files with type-aware linting and enabled only this rule. The strict comparison used the built plugin shared by `node-cli` and `strict`.

| Control                  | Rules before → after | Diagnostics before → after | Wall-time medians before → after | Paired median and range           |
| ------------------------ | -------------------: | -------------------------: | -------------------------------: | --------------------------------- |
| `.oxlintrc.json`         |            145 → 146 |                      0 → 0 |             267.436 → 266.323 ms | −1.945 ms (−30.859 to +75.688 ms) |
| `node-cli` plus `strict` |            148 → 149 |                      1 → 1 |             240.418 → 246.937 ms | +3.471 ms (−16.797 to +17.214 ms) |

Both ranges cross zero.

```sh
pnpm --silent research:rule-timing typescript/no-misused-promises \
  --options '{"checksConditionals":true,"checksSpreads":false,"checksVoidReturn":false}' \
  --config .oxlintrc.json --pairs 9
pnpm --silent research:rule-timing typescript/no-misused-promises \
  --options '{"checksConditionals":true,"checksSpreads":false,"checksVoidReturn":false}' \
  --preset node-cli --preset strict --pairs 9
```

The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Another sibling repo disables the void-return check. With default options, Oxlint 1.97.0 reported 115 diagnostics there.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Make the promise resolve to a falsy value and assert that the branch is not taken. A cast or boolean conversion that tests the promise itself must fail this test.
