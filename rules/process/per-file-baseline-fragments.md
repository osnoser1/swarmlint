---
id: process/per-file-baseline-fragments
kind: check
verdict: adopt
applies-to: [any]
blocking: true
---

## Agent failure it prevents

Two agents fix violations in different files but conflict on adjacent entries in a shared baseline.

## Configuration

Begin without a baseline. Fix current violations and require ported code to pass on arrival. For unavoidable legacy debt, prefer the [Git-base ratchet](git-base-ratchet.md) when Git history is available. Otherwise, keep one fragment per source file using a mirrored path and only allow an existing allowance to shrink. Use the lower value on a merge conflict. Within a function fragment use unique declaration identities, with source positions to distinguish anonymous declarations. Use the [hotspot check](split-hot-edit-points.md) to find frequently edited shared baselines.

## Message contract

Name the source path, threshold, and fragment when present. Refactor to meet the limit or tighten the named existing fragment to the current value. Resolve a fragment conflict with the lower allowance.

## Evidence

A sibling repo's shared JSON baseline caused 6 of 10 historical merge-queue conflict ejections (PR #814, commit `684199e689`). [Engine policy decision](https://github.com/swarm-ax/agent-orchestration/issues/729) removes baselines from its small TypeScript engine.

## Cost

The sibling measured 6 conflict ejections out of 10. The engine chose to fix eight function-limit findings and remove the shared baseline. Lint runtime delta: not measured.

## Exceptions

Remove the fragment as soon as the source meets the limit or is deleted. A rename moves an existing allowance with its source without increasing it.
