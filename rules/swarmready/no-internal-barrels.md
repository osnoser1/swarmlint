---
id: swarmready/no-internal-barrels
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
status: planned
---

## Agent failure it prevents

Agents add unrelated feature re-exports through a common index and create merge conflicts or hidden import cycles.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-internal-barrels` to `error`. Check internal application modules for barrel re-exports. Leave documented package entrypoints alone. For a size-based native approximation, evaluate `oxc/no-barrel-file` with a lower `threshold` than its default 100.

## Message contract

Name the index and re-exported module. Replace the internal barrel dependency with a direct leaf import, or use the public package subpath across packages.

## Evidence

[t3code restricts its client runtime root import](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts) and names explicit subpaths. A sibling repo audited internal barrels in PR #1115.

## Cost

The sibling audit counted 279 re-exports in 92 application indexes. Lint runtime delta: not measured.

## Exceptions

Document public entrypoints that define a package API. Keep their surface limited to the supported contract.
