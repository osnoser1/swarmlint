---
id: oxc/no-barrel-file
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

A rigid limit of 10 reachable modules can flag public barrels or force a split without removing a shared edit point. Split by cohesion or at measured hot edit points using [split-hot-edit-points](../process/split-hot-edit-points.md) and `swarmready-hotspots`.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": [
    "error",
    {
      "threshold": 10
    }
  ]
}
```

Oxlint defaults to 100 reachable modules. Measure the resolved module graph before choosing a threshold.

## Message contract

Name the barrel and its reachable module count and limit. Replace wildcard re-exports with explicit public exports or import the relevant leaf directly.

## Evidence

In a resolved t3code preflight thresholds 10 and 20 flagged the same 27 files. Startup incidents do not validate a conflict threshold. No threshold for this rule was validated. See the [size and structure study](../../research/size-structure-rules-agent-evidence.md).

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/oxc/no-barrel-file). A sibling repo #1115 counted 279 re-exports in 92 application indexes in a separate internal-barrel audit. The audit measured a different, stricter policy.

## Cost

Five paired, alternating Oxlint 1.97.0 runs over 7,752 t3code files measured an isolated median delta of −4.2 ms; negative values are measurement noise, not demonstrated savings. Diagnostics add one message per finding; forced splits add review and concurrent-edit friction.

Oxlint 1.97.0 reported 0 diagnostics at threshold 10 in a repeat probe at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). A three-file Oxlint 1.97.0 probe with one leaf, one wildcard barrel, and one importer reported one finding at threshold 0 and zero at threshold 10.

## Exceptions

If opting in, scope the rule to code where local evidence supports it. Exclude generated code and retain a reason for each suppression.

## Bypass

Keep behavior tests for extracted code and its existing entrypoints; deleting behavior or compressing code to meet a limit defeats the signal.
