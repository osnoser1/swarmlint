---
id: ci/workflow-entries-exist
kind: ci
verdict: adopt
applies-to: [github-actions, pnpm]
blocking: true
---

## Agent failure it prevents

A PR can remove a package script or local action that a workflow still calls. GitHub accepts the YAML and only fails once a runner reaches that step.

## Configuration

Run `node tools/lint-checks/workflow-entries.ts` from the repository root, or run `pnpm lint`. Scan current workflow and composite action steps for literal pnpm scripts, repository-relative script commands, and local `uses: ./` targets. Resolve named pnpm filters against the root and `packages/*` manifests. Resolve unfiltered commands against the nearest manifest up to the repository root; accept implicit pnpm binary fallback. Check all workflow files so a script deletion is caught even when no workflow changed.

## Message contract

Give the path and line of the YAML value, the missing target, and the repair. Restore the target or change the reference to an existing package script, file, or action manifest. Succeed silently.

## Evidence

A sibling repo removed an entry still called by CI in PR #522. A reviewer caught the failure and PR #540 added a guard.

## Cost

On Linux x64 with Node 26, the check took 0.37 s including pnpm startup. It found zero missing targets in swarmready and reported five in the test fixture.

## Exceptions

The checker skips missing working directories, absolute script paths, multiline quoted strings, commands followed by `|| true`, dynamic shell references, heredoc steps, steps with shell groups or directory changes, script files that earlier commands could create, and paths under `dist`, `build`, `out` or `node_modules`. It accepts a single literal `--filter NAME`, `-F NAME` or `--filter=NAME`, and recognizes `pnpm --silent run <script>`. Other flags and repeated filters fall outside the static contract.

Removing a workflow step or weakening this static check is not detected by this check itself; review workflow and checker changes and retain executable workflow tests.
