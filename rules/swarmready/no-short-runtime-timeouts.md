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

Load the `@osnoser1/swarmready` JS plugin and set `swarmready/no-short-runtime-timeouts` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Check positive explicit `node:test` timeout options, including contextual subtests and constant options. Configure the 5,000 ms default with `["error", {"minTimeoutMs": 6000}]` or, when the option is absent, the compatibility variable `AO_TEST_MIN_TIMEOUT_MS`. Use a positive finite number of milliseconds. Oxlint validates the option during configuration and rejects invalid environment values when initializing the rule on a matching file.

## Message contract

Name the timeout and minimum. Set the runtime timeout to at least 5,000 ms with the reference defaults, or use a fake clock when the test exercises expiration.

## Evidence

[Reference implementation](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs). [t3code's timeout and skip policy](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-test-timeout-or-unreasoned-skip.ts) also limits test-local timeout settings. [Engine test-timing rules and follow-ups](https://github.com/osnoser1/agent-orchestration/issues/716).

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 0 in the public t3code checkout (`9742513fc9`), and 0 in a sibling repo. In this repo, `oxlint --debug timings` measured 0.432 ms for 312 rule callbacks. Median `pnpm lint` across five runs rose from 0.64 s to 0.68 s with all eight rules enabled.

## Exceptions

When the shorter deadline is itself a contract, put the test in a process, integration, end-to-end, or performance lane and place `// timing-exception: no-short-runtime-timeouts #1234 <reason>` immediately above the test call.
