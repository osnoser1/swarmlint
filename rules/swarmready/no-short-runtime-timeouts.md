---
id: swarmready/no-short-runtime-timeouts
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
status: planned
---

## Agent failure it prevents

An agent uses a tiny test deadline to make a test finish quickly. An otherwise correct test then fails under parallel load.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-short-runtime-timeouts` to `error`. Check positive explicit test timeout options, including options in subtests and values held in constants. The reference engine uses a 5,000 ms minimum and a configurable threshold. Validate threshold configuration and report invalid values at startup.

## Message contract

Name the timeout and minimum. Set the runtime timeout to at least 5,000 ms with the reference defaults, or use a fake clock when the test exercises expiration.

## Evidence

[Reference implementation](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs). [t3code's timeout and skip policy](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-test-timeout-or-unreasoned-skip.ts) also limits test-local timeout settings. [Engine test-timing rules and follow-ups](https://github.com/osnoser1/agent-orchestration/issues/716).

## Cost

The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. Lint runtime delta: not measured.

## Exceptions

A dedicated process or integration fixture can document a shorter deadline when that deadline is part of the contract.
