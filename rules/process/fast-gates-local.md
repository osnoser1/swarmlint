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

Run cheap local gates before pushing. In this repository, `pnpm --silent gates` runs formatting, lint (including compiler diagnostics), and repository checks first. It runs unit tests only after those checks pass. Each gate has a ten-minute timeout by default. Set `SWARMREADY_GATE_TIMEOUT_MS` to override it in milliseconds. On POSIX systems, a timeout kills the gate process group and exits 2. The individual commands are also available.

See [instructions to tooling](instructions-to-tooling.md) for adoption conditions and evidence limits.

## Message contract

Print one summary line on success. On failure, show up to 40 lines from the end of each failed gate, prioritizing the Node test failure summary. Print the full log path when truncated, a notice if tests were skipped, and a final `Next:` line for ordinary failures. For a timeout, print one diagnostic naming the gate, the limit, and the reproduction command.

## Evidence

A sibling repo's PR #810 found that local checks taking about one second could have caught 4 of 27 red PR heads. PR #760 stayed red for eight minutes, and PR #756 lost 64 minutes twice.

## Cost

On Node 26.15.0 and pnpm 12.29.0, three fresh runs measured 0.85–3.68 s for the concurrent prerequisite stage and 14.47–44.03 s for a separate test stage. Corresponding complete `pnpm --silent gates` runs took 15.20–44.97 s; tests dominate. The host was shared and heavily loaded during the slower runs (one-minute load average rose from 6 to 138), so these wall times vary with contention. An earlier paired measurement found the prerequisites took 0.82–0.91 s concurrently versus 2.19–2.42 s sequentially. The runner writes full logs for truncated failures in a single temporary directory per invocation and attempts to remove these directories after 24 hours.

## Exceptions

Run checks that share writable state in isolation.

## Bypass

Introduce a temporary defect caught by a prerequisite and a failing test in
separate runs; confirm each makes the gate fail. Compare the configured gate
commands with the required checks to detect removed or weakened coverage.
