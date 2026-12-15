---
id: eslint/max-lines
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

A rigid limit of 400 code lines can force agents to split cohesive code without removing a shared edit point. Split by cohesion or at measured hot edit points using [split-hot-edit-points](../process/split-hot-edit-points.md) and `swarmready-hotspots`; keep independently edited entries out of [central lists](../process/no-central-lists.md).

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 400,
      "skipBlankLines": true,
      "skipComments": true
    }
  ]
}
```

## Message contract

With the configuration above, the observed value and limit count code lines, excluding blank and comment-only lines. Oxlint supplies the diagnostic and does not label its limit as code lines. When presenting the finding, name the location, observed value and limit, and recommend a cohesive extraction that preserves behavior or a focused review of the changed code.

## Evidence

Conflict density per kLOC was flat across file-size groups in the t3code replay; 30 of 32 exact JS/TS conflicts in sibling repos occurred in files at or below 400 lines. No threshold for this rule was validated. See the [size and structure study](../../research/size-structure-rules-agent-evidence.md).

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-lines). A sibling repo #740 and #744 adopted owner-selected limits of 400 source and 600 test code lines for navigation and agent reading cost. Five paired lint runs showed no measurable wall-time change. The value 400 itself was not varied or measured. For conflict exposure, use the [hotspot check](../process/split-hot-edit-points.md) to find shared edit points to split by ownership, and keep independently edited entries out of [central lists](../process/no-central-lists.md).

## Cost

Five paired, alternating Oxlint 1.97.0 runs over 7,752 t3code files measured an isolated median delta of 68.1 ms; negative values are measurement noise, not demonstrated savings. Diagnostics add one message per finding; forced splits add review and concurrent-edit friction.

Oxlint 1.97.0 reported 0 diagnostics at 400 lines at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

On this repository, five interleaved single-threaded Oxlint 1.97.0 runs over 130 files in `tools` and `packages`, with only this rule enabled, found 0 → 0 diagnostics when changing the counting options. Median wall time including `pnpm exec` was 235.2 → 229.5 ms (−5.7 ms); the samples varied and do not establish a speedup. The test override was not included in this comparison. To repeat the comparison, create two temporary configs containing only `{"categories":{"correctness":"off"},"rules":{"eslint/max-lines":["error",{"max":400,"skipBlankLines":true,"skipComments":true}]}}` and the same config with both skip options set to `false`. For each config run `/usr/bin/time pnpm exec oxlint --threads 1 --disable-nested-config --debug timings --config /tmp/max-lines.json tools packages`, substituting its path, and alternate five runs.

The engine overlay did not isolate this rule. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

If opting in, scope the rule to code where local evidence supports it. Exclude generated code and retain a reason for each suppression.

## Bypass

Keep behavior tests for extracted code and its existing entrypoints; deleting behavior or compressing code to meet a limit defeats the signal.
