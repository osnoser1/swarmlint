---
id: typescript/no-misused-promises
kind: lint
verdict: strict
promote-when: with checksConditionals only, most reports are true positives and one is a reproduced defect that tsc TS2801 misses
tracking-issue: https://github.com/swarm-ax/swarmready/issues/336
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent uses a promise directly as a condition, so the branch does not reflect its resolved value.

This rule is enabled according to its catalog verdict.

## Configuration

The generated preset for this verdict uses this setting.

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

The [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) found 39 sites and 1 defect; 6 of 8 adjudicated reports were false positives in other checks.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-misused-promises).

Two sibling repos enable this rule, with one disabling its void-return callback check. [A practitioner analysis of AI-written code](https://dev.to/pertrai1/i-analyzed-500-ai-coding-mistakes-and-built-an-eslint-plugin-to-catch-them-jme) illustrates a related async callback failure where awaiting inside a mapping callback leaves the resulting array of promises unobserved.

Enabling it in a sibling repo (PR #213) reported 14 async event handlers. The fixes wrapped them in `void` without changing rejection handling. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

The macOS trace report recorded 2 tool calls and 2 turns across 2 sites with measurable cost. The independent Linux replication reported a median of 1 turn for 1 site and 2 calls for 2 sites. The macOS report sums verified calls and turns; shared edits can contribute to more than one site.

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Another sibling repo disables the void-return check. With default options, Oxlint 1.97.0 reported 115 diagnostics there.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Make the promise resolve to a falsy value and assert that the branch is not taken. A cast or boolean conversion that tests the promise itself must fail this test.
