---
id: swarmready/descriptor-lock-identity
kind: lint
verdict: adopt
applies-to: [typescript, node]
blocking: true
status: planned
---

## Agent failure it prevents

An agent captures a newly acquired lock's identity by reopening its pathname. If the path already points to a replacement, cleanup may mistake the replacement for a lock it owns.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/descriptor-lock-identity` to `error`. Apply to Node lock adapters. Detect attempts to obtain lock identity from a pathname immediately after that path was opened exclusively using `wx`.

## Message contract

Name the reopened path. Capture identity from the descriptor returned by exclusive creation, for example `fstatSync(fd)` or the repository's descriptor-based helper. Close the descriptor when ownership ends.

## Evidence

A sibling repo centralized recovery-lock ownership in PR #431 (commit `7859c16366`). Its resource-ownership plugin guards the descriptor capture so cleanup can distinguish the original lock from a replacement.

## Cost

A read-only replay of the released plugin against the incident's 18 contract fixtures reported 5 diagnostics, one for each pathname-identity violation. The other 13 fixtures passed. This measures the fixture set. Runtime: not measured.

## Exceptions

Permit subsequent pathname checks that verify the current lock against its previously captured descriptor identity. Independent pathname inspection does not need this lock policy.
