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

Expose a local command that runs independent, read-only checks in parallel. In this repository, run `pnpm --silent gates` for formatting, lint, typechecking, unit tests, and repository checks. This keeps the CI commands available individually.

## Message contract

Print one summary line on success. On failure, show up to 40 lines per failed gate, the full log path when truncated, and a final `Next:` line with a repair or reproduction command.

## Evidence

A sibling repo's PR #810 found that local checks taking about one second could have caught 4 of 27 red PR heads. PR #760 stayed red for eight minutes, and PR #756 lost 64 minutes twice.

## Cost

Two local Node 26 runs took 9.43–9.87 s through the gate runner and 9.25–9.39 s for the same five commands in sequence. Unit tests accounted for 7.76–7.97 s in the sequential runs. The gates use installed dependencies and write a uniquely named temporary log only for truncated failure output.

## Exceptions

Checks that share writable state must run independently in isolated directories or run outside the parallel group.
