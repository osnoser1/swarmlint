---
id: swarmlint/descriptor-lock-identity
kind: lint
verdict: discourage
applies-to: [typescript, node]
blocking: false
status: planned
---

## Agent failure it prevents

An agent writes lock-owner data by reopening a path after exclusive creation. A replacement file at that path can receive the wrong owner's data.

## Configuration

Load the planned `swarmlint` JS plugin and set `swarmlint/descriptor-lock-identity` to `off`. Candidate scope is Node file-lock adapters that open a lock with `wx` and then persist ownership metadata.

## Message contract

Name the reopened path. Write owner metadata through the descriptor returned by exclusive creation and close that descriptor in `finally`.

## Evidence

A sibling repo's resource-ownership plugin checks for writing to a path immediately after acquiring its descriptor. Its contract suite exercises lock identity (PR #431).

## Cost

No comparable adoption count or runtime sample is available. Lint runtime delta: not measured.

## Exceptions

Apply only to code that persists lock metadata after exclusive open. Ordinary path-based writes outside the lock protocol are valid.
