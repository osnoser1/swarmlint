---
id: process/agent-readable-diagnostics
kind: check
verdict: adopt
applies-to: [any]
blocking: true
---

## Agent failure it prevents

An agent gets a check failure with no source location or repair path and has to guess how to recover.

## Configuration

Print one line per custom finding as `file:line: tool(rule): <what fails>. <admissible alternative or exact command>`. Use `oxlint --format=agent` in agent loops. JSON may expose the same fields for automation. Exit 1 on blocking violations. Keep headroom notices advisory, and configure lint rules as errors or off.

## Message contract

Show the observed value and limit when applicable. Example output: `src/parser.ts:40: oxlint(complexity): Modified complexity is 23 (limit 20). Extract the token validation paths into a named helper.`

## Evidence

[External checker study](https://arxiv.org/abs/2611.29162) measured valid repair rising from 39% to 84%. [Ablation study](https://arxiv.org/abs/2607.14167) found that admissible alternatives accounted for most of the gain in its TextWorld tasks. [t3code's severity decision](https://github.com/pingdotgg/t3code/pull/53486) treats rules as errors or off.

## Cost

[The engine had four diagnostic styles](https://github.com/swarm-ax/agent-orchestration/issues/739) to normalize. t3code counted 93 non-blocking lint warnings before its migration. Lint runtime delta: not measured.

## Exceptions

Oxlint's agent formatter includes a column and can emit a separate help line. Preserve those native fields when consuming its output.
