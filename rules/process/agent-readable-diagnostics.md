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

Print one line per custom finding as `file:line: tool(rule): <what fails>. <admissible alternative or exact command>`. Use `oxlint --format=agent` in agent loops. Use a shared tool prefix and end failed runs with a `Next:` line naming the admissible alternative or exact command. Keep successful checks silent, except for a one-line aggregate summary when useful. Cap long lists and provide a full-output option or log path. Offer `--json` for automation. Exit 0 for advisory findings and 1 for blocking findings.

## Message contract

Show the observed value and limit when applicable. Example output: `src/parser.ts:40: oxlint(complexity): Modified complexity is 23 (limit 20). Extract the token validation paths into a named helper.`

### CLI output

`node tools/check.ts --json` writes one JSON object to stdout. `pnpm --silent gates --json` writes one JSON object per gate on its own line, in stage order, including a skipped test. An invocation that fails before reaching any gate writes a single object with `check: "gates"`.

- `check` names the repository check or gate. `severity` is `ok`, `error`, or `skipped`.
- `problem` describes an error or skip. `details`, when present, contains the displayed findings or gate output lines. `truncated` counts omitted lines or findings, including zero when all were shown. `log` gives the full output path for a truncated gate.
- `next` provides a repair or reproduction command when available. The repository check offers `--full` only when findings were omitted.
- The private-term scan writes a notice to stderr if its default terms file is unavailable, including in JSON mode.

Both commands exit 0 on success, 1 on blocking findings or failed checks, and 2 on invalid usage or execution errors such as a timeout. A timed-out gate reports one diagnostic naming the gate and its timeout, with the command to investigate.

For `tools/check.ts`, this replaces the former exit code 1 for usage and runtime errors. An empty `--pr-body ""` is a usage error (exit 2), rather than a silent pass. Successful non-JSON runs print nothing instead of `all checks passed`.

### Bypass

Removing a check or weakening its findings is not an admissible repair. Contract tests exercise violations and assert their diagnostics and exit codes; review changes to those tests alongside any check changes.

## Evidence

[External checker study](https://arxiv.org/abs/2611.29162) measured valid repair rising from 39% to 84%. [Ablation study](https://arxiv.org/abs/2607.14167) measured a 42–44 percentage-point repair gain from admissible alternatives, with similar results for JSON and concise prose. [t3code's severity decision](https://github.com/pingdotgg/t3code/pull/53486) treats rules as errors or off.

## Cost

[The engine had four diagnostic styles](https://github.com/swarm-ax/agent-orchestration/issues/739) to normalize. t3code counted 93 non-blocking lint warnings before its migration. In a 13-finding fixture, the repository check printed 10 findings, one omission notice, and two closing lines. The median wall time for three local `pnpm --silent check` runs was 0.35 s with compact output and 0.40 s before the change.

## Exceptions

Oxlint's agent formatter includes a column and can emit a separate help line. Preserve those native fields when consuming its output.
