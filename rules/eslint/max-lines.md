---
id: eslint/max-lines
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

Agents keep adding unrelated behaviors to a large file, increasing navigation and reading costs.

## Configuration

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

Set `"eslint/max-lines": ["error", {"max": 400, "skipBlankLines": true, "skipComments": true}]` under `rules` in `.oxlintrc.json`. For test files, add a later override matching your test paths with the same options and `"max": 600`. The generated preset supports one fragment per rule, so it cannot express both limits in this entry.

## Message contract

Print the path, line count and limit. Split the file at a responsibility boundary until each source file is at most 400 code lines, or each test file meets its configured limit.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-lines). A sibling repo #740 and #744 adopted owner-selected limits of 400 source and 600 test code lines for navigation and agent reading cost. Five paired lint runs showed no measurable wall-time change. The value 400 itself was not varied or measured. For conflict exposure, use the [hotspot check](../process/split-hot-edit-points.md) to find shared edit points to split by ownership, and keep independently edited entries out of [central lists](../process/no-central-lists.md).

## Cost

Oxlint 1.97.0 reported 0 diagnostics at 400 lines at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

On this repository, five interleaved single-threaded Oxlint 1.97.0 runs over 130 files in `tools` and `packages`, with only this rule enabled, found 0 → 0 diagnostics when changing the counting options. Median wall time including `pnpm exec` was 235.2 → 229.5 ms (−5.7 ms); the samples varied and do not establish a speedup. The test override was not included in this comparison.

Isolated runtime for this rule in the engine overlay was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Exclude generated or vendored files by path. Fix editable files before enabling the rule. If legacy debt cannot be fixed immediately, use the per-file baseline-fragment policy.

## Bypass

Verify imports and exercise each moved feature through its existing entrypoint. Deleting code solely to meet the line limit must fail a contract test.
