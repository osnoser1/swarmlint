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

A history scan of six repositories counted inline `oxlint-disable` and `eslint-disable` directives that target policy rules: the default protected list plus each repository's own boundary, size, and test-timing rules. Across 22,596 merged landings, 132 such directives were added. The scan splits them by an estimate, not by reviewed intent: a directive counts as arriving with its rule when the same landing also names that rule outside a directive. By that estimate, 114 arrived with a rule introduction or tightening, 1 was copied when a file was split, and 17 later bypassed a rule already in force; all 114 and 15 of the 17 carried a reason. The estimate does not separate existing debt from exceptions for new code: of the 114, 109 sit in files that existed before the landing, which is consistent with existing debt but does not prove it, and 5 sit in files the landing created, such as a new adapter that t3code [PR #4849](https://github.com/pingdotgg/t3code/pull/4849) exempted from `no-restricted-imports`. The 17 later bypasses were 11 in [t3code](https://github.com/pingdotgg/t3code) (`no-restricted-imports` and timing rules), 2 `max-lines` disables in one sibling repo, 2 test-timing disables in another, and 2 module-boundary disables without a reason in a third, later removed. That is 0.075 bypasses per 100 landings. None targeted `complexity`, `max-statements`, `max-depth`, `max-params`, parent-relative imports, or barrels.

## Cost

A scan of the reference engine at `92b121a` found 0 existing disables of protected rules. When they landed, the sibling guard (PR #1115) and [agent-orchestration PR #867](https://github.com/swarm-ax/agent-orchestration/pull/867) each found 0 protected directives and forced 0 removals. At their current heads, two sibling repos hold 29 and 38 reasoned policy suppressions, and t3code holds 14. The introduction timing does not show how many existing suppressions an adopter would move into path-specific configuration rather than fix; no adoption has measured that migration. Median callback time was 1.08 ms over 270 calls in this repository, across seven one-thread Oxlint 1.97.0 runs; see the [callback timing procedure](../../research/rule-callback-timings.md). Enabling both suppression rules and adding their source and fixtures changed median `pnpm lint` wall time from 0.49 s to 0.60 s over five runs each.

## Exceptions

No inline exceptions. Apply an approved path-specific configuration change only when the policy requires a documented exception.

## Bypass

Named and blanket disables of protected rules are rejected, including directives targeting this guard itself. Lint fixtures with a protected disable and a same-line disable pair; both must report. Keep a real-linter probe with a protected violation and a directive. Run the protected check and behavioral tests after removing a directive to detect deletion or weakening of the guarded code. Require review for changes to preset severity, file coverage, or the protected rule list.
