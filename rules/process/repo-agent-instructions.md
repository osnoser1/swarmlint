---
id: process/repo-agent-instructions
kind: template
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

Agents load extensive procedures for work they may never do, then duplicate
instructions or edit shared lists when adding independent features.

## Configuration

Keep repository-wide invariants in root `AGENTS.md`, followed by a short
table mapping stable task categories to sections in the documents that own
them. For example, in this repository:

| Task                          | Read                             |
| ----------------------------- | -------------------------------- |
| Run repository validation     | [Checks](../../README.md#checks) |
| Find where a new rule belongs | [Layout](../../README.md#layout) |

Keep detailed procedures in focused documents with stable headings. Put each
independently edited rule, baseline, or exception in its own fragment beside
its owner. Discover fragments by convention so adding one requires zero
central-list edits. Across packages use the documented public exports, and
within a package import leaf modules.

## Message contract

For a broken route, report the row and ask the author to point it at the
owning section. For a new item added to a central registry, name the fragment
path and the discovery convention it should use.

## Evidence

Swarmready #11 records the cost of oversized instruction files. A sibling
repo's PR #1714 describes convention-based parallel boundaries. Another
sibling repo's PR #814 measured six out of ten merge-queue conflict ejections
from a single shared baseline.

## Cost

A sibling repo's routing file measured 53 lines and 6,031 bytes. That root
file is loaded for every task, plus the instructions for the chosen route.
At four bytes per token, the root file is approximately 1,500 tokens before
any routed reading. The pattern adds no validation process.

## Exceptions

Place a rule that applies to every task directly in the root file. Put a
rule for one subtree in that subtree's instructions.

### Bypass

Check links with the repository's Markdown link checker. In review, trace an
example task to its actual owner and verify that a second item can be added
without editing a shared list. Deleting the affected route or pointing it at
a generic index leaves the task without an owner and fails the trace.
