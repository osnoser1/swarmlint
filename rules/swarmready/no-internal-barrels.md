---
id: swarmready/no-internal-barrels
kind: lint
verdict: adopt
applies-to: [javascript, typescript, project-specific]
blocking: true
---

## Agent failure it prevents

Agents add unrelated feature re-exports through a common index and create merge conflicts or hidden import cycles.

## Configuration

```json oxlint
{
  "rule": "error",
  "files": ["**/index.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"]
}
```

Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/no-internal-barrels": "error"` in an override matching internal indexes, such as `**/index.{js,cjs,mjs,jsx,ts,cts,mts,tsx}`. The rule checks any file selected by the override and reports re-exports even for a single dependency. It covers star, namespace, named and type-only re-exports, including directly re-exported import bindings. Local implementations and declarations are allowed.

The preset does not enable this project-specific rule. Select internal paths in your own override. Oxlint's native [`oxc/no-barrel-file`](../oxc/no-barrel-file.md) can also catch large import graphs with a configurable threshold, which defaults to 100. Keep the internal-index override when a single feature re-export would create a shared edit point. Use the [hotspot check](../process/split-hot-edit-points.md) to find frequently edited indexes.

## Message contract

Name the index and re-exported module. Replace the internal barrel dependency with a direct leaf import, or use the public package subpath across packages.

## Evidence

[t3code restricts its client runtime root import](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts) and names explicit subpaths. A sibling repo #1115 inventoried 279 internal re-exported bindings in 92 application indexes and blocked additions. A sibling repo #1119 removed a re-export implicated in a real import cycle. A sibling repo #1714 recorded a real conflict on a registry index. These incidents support the shared-edit-point mechanism, but no post-rollout count of conflicts avoided was measured. See also the [agent-orchestration tooling guardrails proposal](https://github.com/swarm-ax/agent-orchestration/issues/599).

## Cost

A sibling audit counted 279 re-exports in 92 application indexes. An Oxlint 1.97.0 inventory for all index files in the scanned paths reported 0 diagnostics in the agent-orchestration engine at `cc772276` and 135 in t3code application and tooling at `9742513fc9`. The scans covered 35 and 6,605 files respectively before public-entrypoint exclusions. In a standalone t3code inventory run, `oxlint --debug=timings` reported 0.640 ms over 155 callbacks. This repository's exact public-entrypoint exclusion leaves no internal indexes to time locally. On a synthetic workspace with 1,000 internal indexes across 20 packages, five single-threaded Oxlint 1.97.0 runs had median wall times of 119.4 ms before automatic exemptions and 118.6 ms after (−0.8 ms); the measurement includes process startup and diagnostics.

## Exceptions

The rule automatically exempts exact file targets in the nearest package’s `exports`, including conditional and subpath exports. Missing or malformed manifests provide no exemptions. Exports are cached for the duration of the lint worker; restart lint after changing a manifest.

Wildcard export targets are not automatically exempted: pattern precedence and null exclusions require resolving the public subpath as well as the target. For public files exposed by wildcards, use a later override setting `swarmready/no-internal-barrels` to `off` for exact entry paths. Keep each public surface limited to its supported contract and review exceptions.

Historically, a consumer loaded the packaged 0.3.1 base preset and added an exact override for its exported `src/public/index.ts`. A matching re-export in `src/internal/index.ts` produced one diagnostic with Oxlint 1.97.0. The public file produced zero, and the Node 26 consumer could import the public export by package name.

### Limits

Export assignments to local implementations are allowed. The rule follows direct import bindings, including TypeScript external import-equals declarations. Computed or indirect CommonJS exports are outside this check.

## Bypass

Changing a direct re-export to `export = importedBinding` or re-exporting an external import-equals binding still reports the owning module.
