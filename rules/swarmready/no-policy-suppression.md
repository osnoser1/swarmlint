---
id: swarmready/no-policy-suppression
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent bypasses a size, boundary, or test-timing rule locally and leaves a project-wide policy unenforced.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Load the [`@swarm-ax/swarmready` JS plugin](../../packages/swarmready/src/index.ts), set `swarmready/no-policy-suppression` to `error`, and set `options.respectEslintDisableDirectives` to `false` as in [the repository's Oxlint config](../../.oxlintrc.json). The rule rejects named policy disables and blanket directives.

By default it protects [boundary, size, and test-timing rules](../../packages/swarmready/src/policy/). To replace that list, configure `["error", { "rules": ["eslint/max-lines", { "rule": "import/no-relative-parent-imports", "repair": "use the public package entrypoint" }] }]`. An entry may be a rule ID or an object with an optional `repair`. Both suppression checks remain protected with any list.

## Message contract

Anchor the report at end of file and include `Directive at L:C.` in the
message: a same-line directive pair could otherwise suppress the report. Name
the suppressed policy rule and its admissible repair. Remove the disable and apply the repair. Route any genuine project-wide exception through reviewed policy configuration.

## Evidence

A sibling repo protects boundary and file-size rules this way (PR #1115). The engine lists the port in [its guardrail backlog](https://github.com/swarm-ax/agent-orchestration/issues/599).

## Cost

A scan of the reference engine at `92b121a` found 0 existing disables of protected rules. Oxlint 1.97 measured 1.350 ms across 46 JS rule calls in this repository. Enabling both suppression rules and adding their source and fixtures changed median `pnpm lint` wall time from 0.49 s to 0.60 s over five runs each.

## Exceptions

No inline exceptions. Apply an approved path-specific configuration change only when the policy requires a documented exception.

### Bypass

Named and blanket disables of protected rules are rejected, including directives targeting this guard itself. Lint fixtures with a protected disable and a same-line disable pair; both must report. Keep a real-linter probe with a protected violation and a directive. Run the protected check and behavioral tests after removing a directive to detect deletion or weakening of the guarded code. Require review for changes to preset severity, file coverage, or the protected rule list.
