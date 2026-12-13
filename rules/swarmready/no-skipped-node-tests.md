---
id: swarmready/no-skipped-node-tests
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
status: planned
---

## Agent failure it prevents

An agent makes a noisy test suite pass by skipping a test without leaving a release condition or responsible issue.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-skipped-node-tests` to `error`. Check `node:test` skip forms including contextual subtests. Reject unconditional skips without a tracked, reasoned quarantine. Keep platform capability checks explicit.

## Message contract

Name the skipped test and the missing reason. Restore the test or attach the issue and quarantine explanation using `// quarantine: #1234 <reason>`.

## Evidence

[t3code's timeout and skip rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-test-timeout-or-unreasoned-skip.ts) implements reasoned quarantines. [The engine timing plugin](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) covers Node test APIs.

## Cost

The existing engine rule reported 0 diagnostics over `src` and `tooling` at `92b121a` in an Oxlint 1.97.0 probe. Lint runtime delta: not measured.

## Exceptions

An unsupported environment can skip a capability test explicitly. Run that test in at least one CI environment that supplies the required capability.
