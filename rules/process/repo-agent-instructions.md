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

Adapt [the AGENTS.md template](../../templates/AGENTS.md) to the repository.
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
repo's PR #1714 describes convention-based parallel boundaries. [OpenAI's
harness engineering account](https://openai.com/index/harness-engineering/)
recommends an approximately 100-line index to focused documents. In an
[empirical study](https://arxiv.org/abs/2602.11988), repository-level context
files increased inference cost by over 20% on average without generally
improving task success; this is not a measurement of this routing pattern.

## Cost

On 2026-12-14, a sibling repo's root routing file measured 53 lines and
6,031 bytes. That root file is loaded for every task, plus the instructions
for the chosen route. At an illustrative four bytes per token, the root file
is approximately 1,500 tokens before any routed reading. Keep linked documents
focused and short enough for their task; split lengthy procedures by stable
heading or task so agents can read only the relevant section. Their loaded
content adds to the token cost. The pattern adds no validation process.
The template and catalog link changed median Oxlint wall time from 0.28 s to
0.31 s across three local runs each (0.03 s increase).

## Exceptions

Place a rule that applies to every task directly in the root file. Put a
rule for one subtree in that subtree's instructions.

## Bypass

Check links with the repository's Markdown link checker. In review, trace an
example task to its actual owner and verify that a second item can be added
without editing a shared list. Deleting the affected route or pointing it at
a generic index leaves the task without an owner and fails the trace.
