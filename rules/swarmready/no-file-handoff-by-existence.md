---
id: swarmready/no-file-handoff-by-existence
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

An agent uses a file's presence as a readiness signal and a concurrent reader observes it before the writer has finished.

## Configuration

```json oxlint
{
  "rule": "error",
  "files": ["**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-file-handoff-by-existence` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Apply to tests that coordinate subprocesses or asynchronous work. The rule recognizes filesystem existence and access checks in loop conditions, retry loops that break on readiness, and callbacks to `waitFor`, `waitUntil`, and `poll`.

## Message contract

Name the existence poll. Await a readiness message from the writer on IPC or publish the complete artifact with an atomic rename and await the writer's completion.

## Evidence

[Engine scope and false-positive inventory](https://github.com/swarm-ax/agent-orchestration/issues/716). A sibling repo ported a matching test rule in PR #815. In a stress reproduction for its #824, 5,957 of 478,423 reads during in-place rewrites were torn, and zero of 480,686 reads with atomic publication. Its #832 found 33 read sites that read after existence-only waits.

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 0 in the public t3code checkout (`9742513fc9`, excluding `.repos/`), and 23 in a sibling repo. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

Assertions after the producer completes and ordinary iteration over different files are allowed.
