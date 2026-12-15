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

Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/descriptor-lock-identity": "error"` for Node lock adapters. See [this repository's Oxlint config](../../.oxlintrc.json). It pairs exclusive creation via Node fs imports or CommonJS require with a subsequent pathname identity lookup in the same straight-line statement sequence or its following try body. It recognizes synchronous creation and awaited promise-based creation, exclusive string modes `"wx"`, `"wx+"`, `"ax"`, and `"ax+"`, and bitwise combinations containing the fs `O_CREAT` and `O_EXCL` constants. It checks whole stat results, inode and device access, and lookups inside a direct `Promise.all` array.

To check a repository's imported `fileIdentity` helper, configure `["error", {"identityModules": ["./lock-state.ts"]}]` with the exact module specifiers used by the lock adapters. The default list is empty.

## Message contract

Name the reopened path. Capture identity from the descriptor returned by exclusive creation, for example `fstatSync(fd)` or the repository's descriptor-based helper. Close the descriptor when ownership ends.

## Evidence

A sibling repo centralized recovery-lock ownership in PR #431 (commit `7859c16366`). Its resource-ownership plugin guards the descriptor capture so cleanup can distinguish the original lock from a replacement.

## Cost

The sibling incident replay reports 6 diagnostics across 18 fixtures. The original guard reported 5. This rule also flags a whole `lstatSync` result captured immediately after acquisition. A scan with Oxlint 1.97.0 found 0 diagnostics in the agent-orchestration engine at `cc772276` (35 files) and 0 in the t3code application and tooling scan at `9742513fc9` (6,605 files). Median callback time was 2.46 ms over 1,145 calls in this repository, across seven one-thread Oxlint 1.97.0 runs; see the [callback timing procedure](../../research/rule-callback-timings.md).

## Exceptions

Capture descriptor identity first. Subsequent pathname verification, independent inspection, and inspection of metadata fields other than inode or device are outside the guard. Use reviewed lint configuration for policy exceptions.

### Limits

The check stops at unsupported control flow, writes, and calls that consume the path or descriptor. It matches simple binding aliases and equivalent pathname syntax. Numeric flag literals, `O_EXCL` without `O_CREAT`, asynchronous acquisitions without a visible await, and pathname equivalence through functions or indirect mutations are outside the check.

## Bypass

Separating open and stat with ordinary statements, moving stat into a following try body, or reading only the inode or device still triggers the check. Capture identity from the open descriptor before verifying the pathname.
