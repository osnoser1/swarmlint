---
id: process/single-runtime-pin
kind: check
verdict: adopt
applies-to: [node, pnpm]
blocking: true
---

## Agent failure it prevents

A Node update can change the version downloaded by pnpm while CI or another
agent still uses the version from `.nvmrc`. Conflicting declarations can also
leave pnpm unable to build the downloaded runtime.

## Configuration

Use the exact version in `.nvmrc` as the reference. Align
`devEngines.runtime` and the lower bound of `engines.node` in the root
`package.json`, and keep the corresponding `node@runtime:<version>: true`
entry in the block-style `allowBuilds` map in `pnpm-workspace.yaml`.

Run `pnpm lint`. Swarmready discovers `tools/lint-checks/runtime-pin.ts`
automatically. To verify the active Node executable directly, run
`node tools/lint-checks/runtime-pin.ts`.

## Message contract

Success is silent. A failure identifies the file and the expected declaration
or the command to select the pinned runtime.

## Evidence

Swarmready #8 records four declarations that Dependabot can update separately.
[Agent-orchestration PR #663](https://github.com/osnoser1/agent-orchestration/pull/663)
introduced a consistency check for the same setup.

## Cost

The check found zero mismatches in the checkout and rejected seven isolated
violations, including an older active Node and a stale extra build approval.
On Node 26.15.0, 21 standalone invocations took a median 53.1 ms
(37.7–74.4 ms), including process startup. It reads three small files with no
network access or dependency installation.

## Exceptions

Update the declarations together when changing Node. Repositories with a
different runtime policy should adapt the accepted engine range and workspace
configuration to their own pin.
