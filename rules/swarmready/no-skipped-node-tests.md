---
id: swarmready/no-skipped-node-tests
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

An agent makes a noisy test suite pass by skipping a test without leaving a release condition or responsible issue.

## Configuration

Load the `@osnoser1/swarmready` JS plugin and set `swarmready/no-skipped-node-tests` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Check `node:test` skip modifiers, `skip` options, and contextual `t.skip()` calls. A quarantine comment applies to the single call immediately below it.

## Message contract

Name the skipped test and the missing reason. Restore the test or attach the issue and quarantine explanation using `// quarantine: #1234 <reason>`.

## Evidence

[t3code's timeout and skip rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-test-timeout-or-unreasoned-skip.ts) implements reasoned quarantines. [The engine timing plugin](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) covers Node test APIs.

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 0 in the public t3code checkout (`9742513fc9`), and 0 in a sibling repo. In this repo, `oxlint --debug timings` measured 0.573 ms for 312 rule callbacks. Median `pnpm lint` across five runs rose from 0.64 s to 0.68 s with all eight rules enabled.

## Exceptions

Use an explicit platform or environment capability predicate for unsupported environments. For a custom capability predicate guarding `t.skip()`, place `// capability: <reason>` immediately above the guard. Run each capability test in at least one CI environment that supplies it.
