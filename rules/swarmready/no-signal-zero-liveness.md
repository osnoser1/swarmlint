---
id: swarmready/no-signal-zero-liveness
kind: lint
verdict: discourage
applies-to: [typescript, node]
blocking: false
---

## Agent failure it prevents

An agent uses `process.kill(pid, 0)` to decide whether a lock owner can still run. A zombie can answer the probe until it is reaped, so the lock never recovers.

## Configuration

Keep this rule opt-in. Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/no-signal-zero-liveness": "error"` in an override for Node modules that make ownership or liveness decisions. The rule detects statically known zero signals to Node's process kill API, including global and imported bindings. It leaves unresolved dynamic calls and signals to the caller's runtime checks.

## Message contract

Say that signal zero also succeeds for zombies. Await the child's exit when the application owns the child, or use process inspection that rejects zombies. Linux exposes state `Z` in `/proc/<pid>/stat`.

## Evidence

A sibling repo's PR #1685 fixed an unreaped resource owner that a signal-zero probe treated as live.

## Cost

An unscoped scan of this repository found 3 probes in process integration tests. Those tests check whether a PID exists. Median callback time was 1.89 ms over 7,516 calls in this repository, across seven one-thread Oxlint 1.97.0 runs; see the [callback timing procedure](../../research/rule-callback-timings.md). The replay emitted one agent-format line of 248 characters (roughly 62 tokens). Consumer timing has yet to be measured. A path-specific opt-in requires no shared baseline.

## Exceptions

Scope the rule to liveness decisions. Tests that check PID existence or probe signal delivery permission can use a reviewed scope exemption.

## Bypass

Renaming an import or moving a statically known zero into a constant still triggers the check. `swarmready/no-policy-suppression` detects inline disables. An ownership recovery test with an unreaped child detects a removed, always-live, or always-dead check when it asserts that both live owners and zombies are handled correctly.
