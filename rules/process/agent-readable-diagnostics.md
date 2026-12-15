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

Print one line per custom finding as `file:line: tool(rule): <what fails>. <admissible alternative or exact command>`. Use `oxlint --format=agent` in agent loops. Use a shared tool prefix and end failed runs with a `Next:` line naming the admissible alternative or exact command. Keep successful checks silent, except for a one-line aggregate summary when useful. Cap long lists and provide a full-output option or log path. Offer `--json` for automation. For native tool consumers, use a documented structured format as in [agent-session output parity](agent-session-output-parity.md). Exit 0 for advisory findings and 1 for blocking findings.

See [instructions to tooling](instructions-to-tooling.md) for adoption conditions and evidence limits.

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

## Evidence

[External checker study](https://arxiv.org/abs/2611.29162) measured valid repair rising from 39% to 84%. [Ablation study](https://arxiv.org/abs/2607.14167) measured a 42–44 percentage-point repair gain from admissible alternatives, with similar results for JSON and concise prose. [t3code's severity decision](https://github.com/pingdotgg/t3code/pull/53486) treats rules as errors or off. A replay of the rule’s internal path regex against the helpers moved in [t3code #55682](https://github.com/pingdotgg/t3code/pull/55682) accepts 10 of 10 helper paths before the move and 0 of 10 after it, while the outer glob still selects them. A seeded violating fixture through the full runner detects this gap; a nonempty-glob check does not.

## Cost

[The engine had four diagnostic styles](https://github.com/swarm-ax/agent-orchestration/issues/739) to normalize. t3code counted 93 non-blocking lint warnings before its migration. In a 13-finding fixture, the repository check printed 10 findings, one omission notice, and two closing lines. The median wall time for three local `pnpm --silent check` runs was 0.35 s with compact output and 0.40 s before the change.

## Exceptions

Oxlint 1.97.0's diagnostic JSON has a top-level `diagnostics` array. A one-file `debugger;` probe with `-A all -D eslint/no-debugger` and `--format=json` emitted `code`, `filename`, `help`, `labels`, `message`, `severity`, and `url` for the finding. With that fixture named `fixture.ts`, the raw stdout sizes were 115 bytes for agent format, 228 for GitHub annotations, 507 for JSON, and 1,616 for SARIF. With tiktoken 0.12.0, `cl100k_base` counted 28, 70, 136, and 395 tokens respectively. `o200k_base` counted 28, 70, 138, and 396. Counts include formatting and path text, so measure your own output before setting a budget. Use agent output for interactive repair, JSON for a tool consuming diagnostics, GitHub format for workflow annotations, and SARIF for code scanning.

## Bypass

Removing a check or weakening its findings is not an admissible repair. Contract tests exercise violations and assert their diagnostics and exit codes; review changes to those tests alongside any check changes.

Use a known failing fixture and require an actionable finding with nonzero exit status. Verify a clean fixture separately. A checker that skips the file, discards an unrecognized field, or treats invalid JSON as an empty result must fail its process test.
