---
id: swarmready/no-relative-package-imports
kind: lint
verdict: adopt
applies-to: [javascript, typescript, project-specific]
blocking: true
---

## Agent failure it prevents

An agent reaches into a neighboring package by file path. A private refactor then breaks the caller and forces changes across package owners.

## Configuration

Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/no-relative-package-imports": "error"` in an override for the package source trees that enforce public boundaries. Scope the override to your workspace layout. The generated presets omit this rule because root build and research tooling can intentionally depend on source files before packages are built.

The owner is the closest ancestor with a named manifest, a workspace root manifest, a manifest matched by workspace patterns, or the topmost manifest in the repository. Workspace patterns come from `package.json#workspaces` and the adjacent `pnpm-workspace.yaml`. A matching `!` pattern excludes a member unless a later pattern includes it. The rule checks static imports, re-exports, dynamic and type imports, TypeScript import assignments, CommonJS loader calls, the Vitest mock family, and `import.meta.resolve` and `import.meta.glob`. It checks relative specifiers it can evaluate statically. For glob arrays it checks each positive pattern, including a statically known relative `base`. A glob can cross through its fixed prefix or through an existing match. Path checks use lexical ownership and leave aliases, absolute paths, symlinks, and runtime-computed specifiers to the workspace's resolver or dependency checks.

Glob matching excludes `**/node_modules/**`, as Vite does. Keep each glob's fixed prefix inside the repository root; narrow a pattern that climbs outside it.

## Message contract

Name the offending path and the target package when its manifest has a name. Keep the dependency and import it through an exported package entry point.

## Evidence

In a sibling repo, PR #1115 found 37 relative imports crossing package boundaries and moved 11 fixture imports to a public entry point.

## Cost

Enabling the rule over all 82 files in this repository found 3 cross-package imports, all in root research tooling. Median callback time was 20.02 ms over seven measured Oxlint 1.97.0 runs with one thread and `--debug timings`. The replay emitted one agent-format line of 187 characters (roughly 47 tokens). The opt-in policy needs no shared baseline or serial coordination.

On 101 source and tool files, three one-thread Oxlint 1.97.0 runs measured a median callback time of 30.749 ms before bounded glob walking and 31.067 ms after it, a 0.318 ms increase. The two revisions have slightly different source files and callback counts.

Seven alternating one-thread runs over 44 files with `oxlint --debug timings` measured median wall time of 154.09 ms before skipped-manifest warnings and 168.82 ms after, a 14.73 ms increase including process startup.

## Exceptions

The rule treats unreadable manifests and non-regular entries (including directories, FIFOs, and sockets) as absent. It follows manifest symlinks to regular files and treats dangling links and loops as absent. For each skipped manifest path, the rule writes at most one actionable warning to stderr per invocation without affecting the lint exit status. Missing manifests and dangling links remain silent. Replace non-regular or looping entries with readable regular files, and restore read permissions to unreadable files.

A nameless manifest used only to set the module type (such as `{"type":"commonjs"}`) inherits its enclosing package unless it is a package boundary. The pnpm reader supports a top-level `packages:` block list of plain or simply quoted patterns. Flow lists, anchors, and escaped or multiline scalars are outside its scope. Use a reviewed override for tooling that intentionally inspects pre-build package source.

### Bypass

Rewriting an import as a re-export, static dynamic import, mock, or literal concatenation still goes through the same boundary check. `swarmready/no-policy-suppression` detects inline disables. Keep an executable consumer test for the imported behavior so deleting the dependency or its caller causes a failure.
