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

```json oxlint
{
  "rule": "error",
  "files": ["**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-wall-clock-assertions` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Trace elapsed durations computed by subtracting a live timestamp into Node assertions (including `t.assert`), `assert`, and `expect` matchers. Locally bound durations and comparisons are covered. Checks of timestamp types, date values, and injected clocks are allowed. The rule recognizes `Date` samples under an explicitly enabled and advanced mock in the same block.

For measured runs, `runtimeFilePattern` replaces the default `.perf.test.*` and `.perf.spec.*` filename pattern. Supply a regular expression string matched against the file path in the rule options.

## Message contract

Name the elapsed-time assertion. Inject a clock, advance mock timers, and assert the state or deterministic duration.

## Evidence

[t3code wall-clock rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-wall-clock-in-tests.ts). [Engine test-timing rules and follow-ups](https://github.com/swarm-ax/agent-orchestration/issues/716).

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 0 in the public t3code checkout (`9742513fc9`, excluding `.repos/`), and 11 in a sibling repo. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

A dedicated `*.perf.test.ts` test with its own calibration and thresholds can place `// timing-exception: no-wall-clock-assertions #1234 <reason>` immediately above the assertion.

### Limits

The rule recognizes known numeric Math transformations, read-only local object-literal properties, and live timestamps compared with a base plus a finite numeric offset. Opaque calls, escaped or mutated objects, arbitrary deadline calculations, and cross-function flow are outside the check. The timing-exception marker is checked for placement, rule, issue-number syntax, and a reason. The offline lint rule cannot verify that a ticket exists or is open without a configured issue tracker and externally supplied state.

### Bypass

Wrapping a live duration in a supported Math call, storing it in a read-only local object, or spelling the bound as a relative deadline still triggers the check. A timing exception in an ordinary unit-test file does not suppress it.
