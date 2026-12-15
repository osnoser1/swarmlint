---
id: process/markdown-table-padding
kind: template
verdict: adopt
applies-to: [markdown]
blocking: false
---

## Agent failure it prevents

Adding one cell to a shared Markdown table can reformat unrelated rows and create conflicts with concurrent edits.

## Configuration

Prefer independent fragments and generated indexes for shared registries. Where a shared table is necessary, configure the Markdown formatter to avoid padding columns to equal widths; preserve valid table delimiters. Verify the formatter's behavior on a sample table before applying it.

## Message contract

Name the table and ask for unpadded cells or a generated index.

## Evidence

In a sibling repo's shared document (PR #1126), a [counterfactual replay](../../research/docs-skills-agent-evidence.md) removed 8 of 15 conflicts by removing column padding; one sentence per line removed none of those 15.

## Cost

The same document had 15 conflicts in the observed replay. Unpadded tables trade source alignment for smaller diffs; the replay did not measure formatter runtime. A one-time reformat can itself conflict with concurrent edits.

## Exceptions

Use alignment when a specific consumer requires it, or when the table is not a shared edit point and alignment helps its maintainers.
