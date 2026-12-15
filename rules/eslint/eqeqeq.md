---
id: eslint/eqeqeq
kind: lint
verdict: strict
promote-when: with null ignored, a flagged loose comparison gives a wrong result on a reachable input
tracking-issue: https://github.com/swarm-ax/swarmready/issues/337
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent relies on implicit coercion across a module boundary and silently accepts inputs with an unexpected representation.

This rule is enabled according to its catalog verdict.

## Configuration

The generated preset for this verdict uses this setting.

```json oxlint
{
  "rule": ["error", "always", { "null": "ignore" }]
}
```

## Message contract

Name the coercive comparison. Normalize the operand explicitly or use `===` or `!==` with the intended type.

## Evidence

The [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) found 37 loose-comparison sites in agent sessions, with agent authorship verified in 12 of 37; the silent defect class was not observable in the study.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/eqeqeq).

Two sibling repos enforce strict equality. One permits loose comparisons specifically against null to test for both null and undefined.

Enabling it in a sibling repo (PR #42) changed 1 numeric comparison without a behavior change. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

The macOS trace report recorded 53 tool calls and 9 turns across 9 sites with measurable cost. The independent Linux replication reported a median of 2 turns for 1 site and 1 call for 2 sites. The macOS report sums verified calls and turns; shared edits can contribute to more than one site.

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

With the catalog setting, Oxlint 1.97.0 reported 34 diagnostics in a sibling repo that exempts null comparisons.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise equal values with distinct representations and unequal values of the accepted type. This catches casts or deleted comparisons that change the accepted inputs.
