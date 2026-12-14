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

```json oxlint
{
  "rule": "error",
  "files": ["**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-skipped-node-tests` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Check `node:test` skip modifiers, `skip` options, and contextual `t.skip()` calls. A quarantine comment applies to the single call immediately below it.

## Message contract

Name the skipped test and the missing reason. Restore the test or attach the issue and quarantine explanation using `// quarantine: #1234 <reason>`.

## Evidence

[t3code's timeout and skip rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-test-timeout-or-unreasoned-skip.ts) implements reasoned quarantines. [The engine timing plugin](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/test-timing/rules.mjs) covers Node test APIs.

The adopt verdict is for Node suites. The engine regression suite verifies detection of `test.skip()`, skip options, and contextual skips on real `node:test` bindings. This plugin tests reasoned quarantines, genuine capability checks, and accidental carryover to another test. [Engine regression fixtures](https://github.com/swarm-ax/agent-orchestration/blob/cc772276/engine/tooling/test-timing/rules.process.test.ts).

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`) and 0 in a sibling repo. The t3code probe is outside this rule’s Node test-runner coverage because t3code uses Vitest. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

Use an explicit capability comparison for unsupported environments. For a custom capability predicate guarding `t.skip()`, place `// capability: <reason>` immediately above the guard. Run each capability test in at least one CI environment that supplies it.

### Limits

The offline rule checks quarantine marker placement, issue-number syntax, and a reason. It cannot verify that the referenced issue exists or is open without a configured issue tracker and externally supplied state. Custom capability predicate semantics are left to review.

### Bypass

A bare environment value in a skip option does not qualify as capability evidence. An explicit platform, architecture, UID, or environment-value comparison qualifies. Every arm of an OR must carry a capability predicate. A documented negation of an environment key may guard a skip option.
