---
id: process/markdown-table-padding
kind: template
verdict: discourage
applies-to: [markdown]
blocking: false
---

## Agent failure it prevents

Adding one cell to a shared Markdown table can reformat unrelated rows and create conflicts with concurrent edits.

## Configuration

Prefer independent fragments and generated indexes for shared registries. Where a shared table is necessary, consider unaligned columns and preserve valid table delimiters. The [dprint Markdown plugin](https://dprint.dev/plugins/markdown/config/#table.cellPadding) supports `"table.cellPadding": "space"` or `"none"`. This repository uses oxfmt, which pads tables; with such a formatter, preserve compact rows manually only where the formatter permits excluding the table or file. Verify the result on a sample and account for the cost of exclusions.

## Message contract

Name the table and ask for unpadded cells or a generated index.

## Evidence

In a sibling repo's shared document (PR #1126), a [counterfactual replay](../../research/docs-skills-agent-evidence.md) removed 8 of 15 conflicts by removing column padding; one sentence per line removed none of those 15.

## Cost

The same document had 15 conflicts in the observed replay. This is one document, not a measured general adoption cost. Unpadded tables trade source alignment for smaller diffs; the replay did not measure formatter runtime. A one-time reformat can itself conflict with concurrent edits.

## Exceptions

Use alignment when a specific consumer requires it, or when the table is not a shared edit point and alignment helps its maintainers.
