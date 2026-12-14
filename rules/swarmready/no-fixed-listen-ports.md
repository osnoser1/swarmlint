---
id: swarmready/no-fixed-listen-ports
kind: lint
verdict: adopt
applies-to: [typescript, node, tests]
blocking: true
---

## Agent failure it prevents

Agents running the same integration tests on a shared host collide on a fixed TCP port.

## Configuration

```json oxlint
{
  "rule": "error",
  "files": [
    "**/*.{test,spec}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}",
    "**/{__fixtures__,fixtures,test-fixtures,test-helpers}/**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"
  ]
}
```

Load the `@swarm-ax/swarmready` JS plugin and set `swarmready/no-fixed-listen-ports` to `error` in test overrides, as in [the repository Oxlint configuration](../../.oxlintrc.json). Apply to tests and fixture listeners. The rule resolves local compile-time constants, including strings and options objects with a `port` property. Port zero and nonnumeric socket paths are allowed.

Set `runtimeFilePattern` to a regular expression string in the rule options to match a custom runtime lane by file path. The default matches `.process`, `.integration`, `.e2e`, and `.perf` before `.test.*` or `.spec.*`.

## Message contract

Name the fixed port. Call `server.listen(0)`, await the listening event, and read the assigned port from `server.address()`.

## Evidence

A sibling repo enforces ephemeral listeners in PR #815. [Engine test-timing rules and follow-ups](https://github.com/swarm-ax/agent-orchestration/issues/716) records additional cases involving constants and strings.

## Cost

Oxlint 1.97.0 reported 0 diagnostics in the agent-orchestration engine (`cc772276`, `src` and `tooling`), 0 in the public t3code checkout (`9742513fc9`, excluding `.repos/`), and 0 in a sibling repo. Median `pnpm lint` across five interleaved runs rose from 0.69 s on `5941a87` to 0.75 s with all eight rules enabled. The first scope-aware callback can absorb Oxlint’s shared scope construction, so use the whole-preset delta for comparison.

## Exceptions

A fixture exercising a fixed-port contract needs an isolated network namespace or a dedicated serial lane. Use a process, integration, end-to-end, or performance test filename and put `// timing-exception: no-fixed-listen-ports #1234 <reason>` immediately above the listener. State how the lane isolates the port.

### Limits

The timing-exception marker is checked for placement, rule, issue-number syntax, and a reason. The offline lint rule cannot verify that the issue exists or is open without a configured issue tracker and externally supplied state.

### Bypass

The marker applies only to the matching rule on the adjacent call in a configured runtime lane. It does not cover the next call.
