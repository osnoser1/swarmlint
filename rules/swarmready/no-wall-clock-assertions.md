---
id: swarmready/no-wall-clock-assertions
kind: lint
verdict: adopt
applies-to: [typescript, tests]
blocking: true
---

## Agent failure it prevents

An agent checks elapsed wall time in a test and creates a failure when parallel work slows the host.

## Configuration

Load the `@osnoser1/swarmready` JS plugin and set `swarmready/no-wall-clock-assertions` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Trace direct and locally bound wall-clock expressions into Node assertions (including `t.assert`), `assert`, and `expect`. Fixed date literals and injected clocks are allowed. The rule recognizes `Date` samples under an explicitly enabled and advanced mock in the same block.

## Message contract

Name the elapsed-time assertion. Inject a clock, advance mock timers, and assert the state or deterministic duration.

## Evidence

[t3code wall-clock rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-wall-clock-in-tests.ts). [Engine test-timing rules and follow-ups](https://github.com/osnoser1/agent-orchestration/issues/716).

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 4 in the public t3code checkout (`9742513fc9`), and 18 in a sibling repo. In this repo, `oxlint --debug timings` measured 0.818 ms for 312 rule callbacks. Median `pnpm lint` across five runs rose from 0.64 s to 0.68 s with all eight rules enabled.

## Exceptions

A dedicated `*.perf.test.ts` test with its own calibration and thresholds can place `// timing-exception: no-wall-clock-assertions #1234 <reason>` immediately above the assertion.
