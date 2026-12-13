---
id: process/fast-gates-local
kind: check
verdict: adopt
applies-to: [any]
blocking: true
---

## Agent failure it prevents

An agent pushes a change before running a cheap check and waits for CI to identify a local defect.

## Configuration

Run cheap local gates before pushing. In this repository, `pnpm --silent gates` runs formatting, lint, typechecking, and repository checks first. It runs unit tests only after those checks pass. Each gate has a ten-minute timeout by default. Set `SWARMREADY_GATE_TIMEOUT_MS` to override it in milliseconds. On POSIX systems, a timeout kills the gate process group and exits 2. The individual commands are also available.

## Message contract

Print one summary line on success. On failure, show up to 40 lines from the end of each failed gate, prioritizing the Node test failure summary. Print the full log path when truncated, a notice if tests were skipped, and a final `Next:` line for ordinary failures. For a timeout, print one diagnostic naming the gate, the limit, and the reproduction command.

## Evidence

A sibling repo's PR #810 found that local checks taking about one second could have caught 4 of 27 red PR heads. PR #760 stayed red for eight minutes, and PR #756 lost 64 minutes twice.

## Cost

Three paired local runs measured 0.82–0.91 s for concurrent prerequisite checks and 2.19–2.42 s in sequence. Three complete staged runs took 24.56–30.97 s through `pnpm --silent gates` on Node 26.15.0 and pnpm 12.29.0. The runner writes full logs for truncated failures in a single temporary directory per invocation and attempts to remove these directories after 24 hours.

## Exceptions

Run checks that share writable state in isolation.
