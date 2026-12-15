---
id: process/doc-size-caps
kind: check
verdict: discourage
applies-to: [markdown]
blocking: false
---

## Agent failure it prevents

A universal blocking line or word limit can split coherent references, compress lines, or truncate useful findings without addressing shared edit points.

## Configuration

Use advisory measurements and split by ownership or task branch when evidence supports it. Respect actual harness limits and investigate hot files; do not impose a universal blocking cap on documentation, references, or skill bodies without local evidence.

## Message contract

Name the measured hot path and suggest the relevant owner or task branch to review.

## Evidence

[The replay](../../research/docs-skills-agent-evidence.md) found no positive association of document length with conflict after stratifying by churn. One sentence per line resolved 8 of 163 Markdown conflicts. [mattpocock/skills #1605](https://github.com/mattpocock/skills/pull/1605) removed a 400-word cap on subagent review reports, which could truncate findings; it was an output cap, not a document-size cap.

## Cost

References of 10–248 lines still had 17 conflicts in 70 pairs in one repository. A local advisory measurement adds inspection work; no runtime cost was measured.

## Exceptions

A locally calibrated threshold can be useful if measured against task quality and maintenance cost. Harness truncation limits remain operational constraints.
