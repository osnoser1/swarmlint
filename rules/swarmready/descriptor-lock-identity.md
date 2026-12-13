---
id: swarmready/descriptor-lock-identity
kind: lint
verdict: adopt
applies-to: [typescript, node]
blocking: true
---

## Agent failure it prevents

An agent captures a newly acquired lock's identity by reopening its pathname. If the path already points to a replacement, cleanup may mistake the replacement for a lock it owns.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/descriptor-lock-identity": "error"` for Node lock adapters. See [this repository's Oxlint config](../../.oxlintrc.json). The rule pairs adjacent direct calls in the same block or declaration, including assignments and awaited calls. It checks an imported `node:fs` `openSync` followed by `statSync` or `lstatSync`, and `node:fs/promises` `open` followed by `stat` or `lstat`. The unprefixed module names and `node:fs` promises namespace also work. Both calls must use the same pathname literal, binding, or member expression. The rule recognizes only the literal flag `"wx"`. Other exclusive modes such as `"ax"` and `"wx+"`, numeric flags built from `O_EXCL`, and flag variables fall outside the check. A `stat` inside a `try` block pairs only with an acquisition in that same block.

To check a repository's imported `fileIdentity` helper, configure `["error", {"identityModules": ["./lock-state.ts"]}]` with the exact module specifiers used by the lock adapters. The default list is empty.

## Message contract

Name the reopened path. Capture identity from the descriptor returned by exclusive creation, for example `fstatSync(fd)` or the repository's descriptor-based helper. Close the descriptor when ownership ends.

## Evidence

A sibling repo centralized recovery-lock ownership in PR #431 (commit `7859c16366`). Its resource-ownership plugin guards the descriptor capture so cleanup can distinguish the original lock from a replacement.

## Cost

The sibling incident replay reports 6 diagnostics across 18 fixtures. The original guard reported 5. This rule also flags a whole `lstatSync` result captured immediately after acquisition. A scan with Oxlint 1.97.0 found 0 diagnostics in the agent-orchestration engine at `cc772276` (35 files) and 0 in the t3code application and tooling scan at `9742513fc9` (6,605 files). The rule took 0.918 ms over 260 callbacks in this repository's `oxlint --debug=timings` run.

## Exceptions

Capture descriptor identity first. Subsequent pathname verification, independent inspection, and direct access to individual metadata fields are outside the guard. Use reviewed lint configuration for policy exceptions.
