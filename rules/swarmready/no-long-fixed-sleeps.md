---
id: swarmready/no-long-fixed-sleeps
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

An agent inserts a large fixed delay in a real-runtime test, raising its CI cost while leaving the test vulnerable to still slower runs.

## Configuration

```json oxlint
{
  "rule": "error",
  "files": ["**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-long-fixed-sleeps` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Report statically resolved real timer delays of 1,000 ms or more, including in process and integration tests. The rule follows aliases created with `node:util`’s `promisify`. Override the threshold with `["error", {"maxFixedSleepMs": 1500}]`. Use a positive finite number of milliseconds.

Set `runtimeFilePattern` to a regular expression string in the rule options to match a custom runtime lane by file path. The default matches `.process`, `.integration`, `.e2e`, and `.perf` before `.test.*` or `.spec.*`.

## Message contract

Name the sleep and duration. Await a completion signal or use bounded backoff with a deadline and a positive readiness predicate.

## Evidence

[Engine timing plugin](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) sets the default threshold. [t3code's real-time wait rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-real-time-wait-in-tests.ts) covers the broader unit-test case. A sibling repo’s #514 replaced real waits of 3.2 s, 6.5 s and 3.5 s. [t3code #53201](https://github.com/pingdotgg/t3code/pull/53201) replaced up to 1,000 polling iterations with a completion signal; [#22564](https://github.com/pingdotgg/t3code/pull/22564) migrated 31 test files to wait for milestones.

## Cost

A sibling repo found fixed timers in 44 test files and attributed 14% of red CI minutes to flaky tests (PR #815, commit `9be57cce1`). Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 0 in the public t3code checkout (`9742513fc9`, excluding `.repos/`), and 5 in a sibling repo. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

A process, integration, end-to-end, or performance test of real timer behavior can place `// timing-exception: no-long-fixed-sleeps #1234 <reason>` on the line immediately before the wait. Each marker applies to the single call named by its rule and location.

### Limits

The timing-exception marker is checked for placement, rule, issue-number syntax, and a reason. The offline lint rule cannot verify that the issue exists or is open without a configured issue tracker and externally supplied state.

## Bypass

The marker applies only to the matching rule on the adjacent call in a configured runtime lane. It does not cover the next call.
