---
id: process/no-central-lists
kind: check
verdict: adopt
applies-to: [any]
blocking: true
---

## Agent failure it prevents

Agents add independent rules or exemptions and repeatedly conflict while registering each item in the same index.

## Configuration

Store each independently edited item in its own file beside its owner. Discover by path convention and generate indexes when a consumer needs one. Use the [hotspot check](split-hot-edit-points.md) to find registries that agents edit frequently.

## Message contract

Name the shared registry and item. Put the item in the owner's convention-discovered directory without adding a manual registry entry.

## Evidence

A sibling repo's shared baseline caused 6 of 10 recent merge-queue conflict ejections (PR #814, commit `684199e689`). [The engine runner proposal](https://github.com/swarm-ax/agent-orchestration/issues/739) applies the same lesson to checks.

## Cost

The shared-file incident caused 6 of 10 recent conflict ejections. Independent registration requires zero edits to a shared list. Lint runtime delta: not measured.

## Exceptions

Use a generated index when an external consumer requires an explicit list. Keep handwritten configuration local to the item that needs it.
