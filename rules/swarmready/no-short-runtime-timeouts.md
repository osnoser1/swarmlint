---
id: swarmready/no-short-runtime-timeouts
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

An agent uses a tiny test deadline to make a test finish quickly. An otherwise correct test then fails under parallel load.

## Configuration

```json oxlint
{
  "rule": "error",
  "files": ["**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-short-runtime-timeouts` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Check positive explicit `node:test` timeout options, including contextual subtests and constant options. Configure the 5,000 ms default with `["error", {"minTimeoutMs": 6000}]`. Use a positive finite number of milliseconds.

Set `runtimeFilePattern` to a regular expression string in the rule options to match a custom runtime lane by file path. The default matches `.process`, `.integration`, `.e2e`, and `.perf` before `.test.*` or `.spec.*`.

## Message contract

Name the timeout and minimum. Set the runtime timeout to at least 5,000 ms with the reference defaults, or use a fake clock when the test exercises expiration.

## Evidence

[Reference implementation](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs). [t3code's timeout and skip policy](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-test-timeout-or-unreasoned-skip.ts) also limits test-local timeout settings. [Engine test-timing rules and follow-ups](https://github.com/swarm-ax/agent-orchestration/issues/716).

The adopt verdict is for Node suites. The engine regression suite exercises real `node:test` registration with 10 ms and 1,000 ms deadlines, and verifies clean results with the 5,000 ms boundary. This plugin also tests constant options and deadlines on contextual subtests. [Engine regression fixtures](https://github.com/swarm-ax/agent-orchestration/blob/cc772276/engine/tooling/test-timing/rules.process.test.ts).

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`) and 0 in a sibling repo. The t3code probe is outside this rule’s Node test-runner coverage because t3code uses Vitest. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

When the shorter deadline is itself a contract, put the test in a process, integration, end-to-end, or performance lane and place `// timing-exception: no-short-runtime-timeouts #1234 <reason>` immediately above the test call.

### Limits

The timing-exception marker is checked for placement, rule, issue-number syntax, and a reason. The offline lint rule cannot verify that the issue exists or is open without a configured issue tracker and externally supplied state.

### Bypass

The marker applies only to the matching rule on the adjacent call in a configured runtime lane. It does not cover the next call.
