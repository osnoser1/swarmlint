---
id: typescript/ban-ts-comment
kind: lint
verdict: strict
promote-when: a flagged ts-ignore hid a real type error, shown by removing it
tracking-issue: https://github.com/swarm-ax/swarmready/issues/338
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent hides a compiler error with a directive whose justification cannot be evaluated by the next editor.

This rule is enabled according to its catalog verdict.

## Configuration

The generated preset for this verdict uses this setting.

```json oxlint
{
  "rule": [
    "error",
    {
      "ts-ignore": true,
      "ts-nocheck": true,
      "ts-expect-error": "allow-with-description",
      "minimumDescriptionLength": 10
    }
  ]
}
```

## Message contract

Name the directive. Fix the type error or, for an intentional negative type test, use `@ts-expect-error -- <reason>` with at least 10 characters of description.

## Evidence

The [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) found 3 ts-ignore sites in agent sessions, with agent authorship verified in 0 of 3; the silent defect class was not observable in the study.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/ban-ts-comment). [t3code's suppression reason rule](https://github.com/pingdotgg/t3code/blob/main/oxlint-plugin-t3code/rules/require-suppression-reason.ts) provides a cross-directive reference.

Enabling it reported 3 directives in each of two sibling repos. No fix exposed a hidden bug. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

The macOS trace report recorded 1,671 tool calls and 0 turns for 1 site with measurable cost, an outlier; the independent Linux replication reported no measured cost. The macOS report sums verified calls and turns; shared edits can contribute to more than one site.

Oxlint 1.97.0 reported 0 diagnostics with default options at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The stricter description minimum was recommended after the default-options probe.

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Both sibling repos report 0 at their current heads.

## Exceptions

Keep an intentional expected error on the smallest applicable line and describe the type contract being tested.

## Bypass

Run the compiler on the repaired code and preserve a negative type fixture for the original error. An unsafe cast or a softer compiler setting must fail that fixture.
