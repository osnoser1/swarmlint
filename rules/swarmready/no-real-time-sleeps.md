---
id: swarmready/no-real-time-sleeps
kind: lint
verdict: adopt
applies-to: [typescript, tests]
blocking: true
---

## Agent failure it prevents

An agent adds a fixed wait to a unit test, consuming CI wall time and still racing the awaited state.

## Configuration

```json oxlint
{
  "rule": "error",
  "files": ["**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-real-time-sleeps` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Detect global and Node callback or promise timers, including aliased `scheduler.wait()` and `scheduler.yield()`. The rule follows aliases created with `node:util`’s `promisify`. A global timer is controlled when its block sets up the matching Node, Vitest, or Jest mock, schedules the timer, and advances the mock in the next statement.

Set `runtimeFilePattern` to a regular expression string in the rule options to match a custom runtime lane by file path. The default matches `.process`, `.integration`, `.e2e`, and `.perf` before `.test.*` or `.spec.*`.

## Message contract

Name the wait. Advance a fake timer with the test runner or await a readiness promise that the tested code resolves.

## Evidence

[t3code's real-time wait rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-real-time-wait-in-tests.ts). [Engine test-timing rules and follow-ups](https://github.com/swarm-ax/agent-orchestration/issues/716). [t3code #53201](https://github.com/pingdotgg/t3code/pull/53201) replaced up to 1,000 polling iterations with a completion signal; [#22564](https://github.com/pingdotgg/t3code/pull/22564) migrated 31 test files to wait for milestones.

## Cost

A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 7 in the public t3code checkout (`9742513fc9`, excluding `.repos/`), and 22 in a sibling repo. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

Run deliberate real-runtime checks in a `*.process.test.ts`, `*.integration.test.ts`, `*.e2e.test.ts`, or `*.perf.test.ts` lane. Await a readiness condition whenever one is available.
