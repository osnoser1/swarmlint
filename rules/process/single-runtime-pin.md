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

Copy `tools/lint-checks/runtime-pin.ts` into the same repository-relative path.
Set these declarations together, using the exact `major.minor.patch` in `.nvmrc`:

- Root `package.json`: set `devEngines.runtime` to
  `{"name":"node","version":"<version>","onFail":"download"}` and
  `engines.node` to `>=<version> <<next-major>`. For example, pinning
  `26.15.0` gives `>=26.15.0 <27`.
- Root `pnpm-workspace.yaml`: add `node@runtime:<version>: true` to the
  block-style `allowBuilds` map, removing any stale Node runtime entries.

This repository’s `tools/lint.ts` runner discovers the check automatically;
elsewhere add `node tools/lint-checks/runtime-pin.ts` to the root lint script.
Run `pnpm lint` locally and in CI. Without `"type": "module"` in the root
`package.json`, Node emits `MODULE_TYPELESS_PACKAGE_JSON` on stderr; add that
field or rename the check to `.mts` and use the new filename in the lint script.

## Message contract

Success is silent. A failure identifies the file and the expected declaration
or the command to select the pinned runtime.

## Evidence

Swarmready #8 records four declarations that Dependabot can update separately.
[Agent-orchestration PR #663](https://github.com/swarm-ax/agent-orchestration/pull/663)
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

### Bypass

Remove or mismatch a runtime declaration in a temporary fixture and run the
lint script; it must fail. This detects removing the check from the script or
weakening the declarations it validates.
