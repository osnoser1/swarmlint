---
id: swarmready/no-direct-process-group-signals
kind: lint
verdict: adopt
applies-to: [typescript, node]
blocking: true
---

## Agent failure it prevents

An agent signals a process group outside the component that tracks its children and owns teardown.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/no-direct-process-group-signals": "error"` for Node code and tests. See [this repository's Oxlint config](../../.oxlintrc.json). The rule detects a negated PID, including multiplication by `-1`, subtraction from zero, and a unary plus around negation. It resolves unshadowed Node process bindings, direct imports, and local const or destructured aliases. It checks the PID in `kill.call(receiver, pid, signal)` as well. Set `["error", {"ownerFunction": "terminateOwnedGroup"}]` to name the approved function. The default refers to the process-group owner's signaling function.

## Message contract

Name the direct group signal and the configured owner function. Route the call through the owner so vanished groups and cleanup failures follow its policy.

## Evidence

A sibling repo migrated two services to a single process-group signaling function in PR #585, then extended the guard to Node defaults and migration overrides in commit `c1613098cc`. The owner handles vanished groups consistently and reports unexpected failures.

## Cost

Applying the sibling's selector to the two source files changed by PR #585 reported 2 violations before the migration and 0 afterward, with the dedicated signaling owner and test fixtures excluded. The Swarmready audit used Oxlint 1.97.0 and reported 0 diagnostics in the agent-orchestration engine at `cc772276` (35 files) and 8 candidates in t3code application and tooling at `9742513fc9` (6,605 files), before any owner exemptions. The rule took 0.309 ms over 753 callbacks in this repository's `oxlint --debug=timings` run.

## Exceptions

Disable the rule for the exact process-group owner file with a reviewed Oxlint override. Single-process liveness probes such as `process.kill(pid, 0)` remain outside the check.

### Limits

Mutable aliases, arbitrary arithmetic, higher-order wrappers, `bind`, and `apply` are outside the check.

### Bypass

Aliases and simple arithmetic spellings still trigger the check. Route the group signal through the configured owner.
