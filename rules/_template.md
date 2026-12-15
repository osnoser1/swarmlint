---
id: <tool>/<rule-name> # e.g. typescript/no-explicit-any, or swarmready/require-suppression-reason
kind: lint | check | ci | template # the kind of consumer-repo guardrail
verdict: adopt | strict | discourage | avoid
promote-when: <measurable criterion> # required for strict
tracking-issue: <GitHub issue URL> # required for strict
applies-to: [typescript] # languages or frameworks
blocking: true | false # fails CI (exit 1) or advises
---

## Agent failure it prevents

One paragraph: what an agent does without this rule, and why it hurts parallel work.

## Configuration

The exact consumer config or check command. For adopted, implemented Oxlint rules, include one JSON block with the fence label `json oxlint`. Set `rule` to the severity or Oxlint rule tuple. Add `files` when the rule needs override globs, and `options` for required Oxlint options. For an Oxlint option entry, use only `options`.

```json oxlint
{
  "rule": "error"
}
```

Remove `promote-when` and `tracking-issue` for entries that do not need them. Strict rules are opt-in through the generated strict preset. Promoting a strict lint rule to adopt requires changing `verdict` to `adopt` and `blocking` to `true`, then regenerating presets.

The TypeScript presets select rules tagged `typescript`. The Node preset also includes those tagged `node`. Use `tests` to describe test-only rules and `files` to define their scope. Add `project-specific` to `applies-to` when enabling a rule requires the consumer's own paths or boundaries. Document its local setup in prose. Run `pnpm presets:generate` after changing preset configuration.

## Message contract

What the diagnostic must say: the location, what fails, and the admissible alternative or exact command.

## Evidence

Links to sources: papers, vendor guidance, or anonymized incidents with numbers.

## Cost

Measured violations or failures found when adopted in a real codebase, plus runtime cost if any.
Include diagnostic output size in tokens and friction for concurrent agents, such as merge conflicts and serialized steps.

## Exceptions

When an inline suppression is allowed, and the reason it must carry.

## Bypass

Optional: say how to detect a bypass, such as deleting or weakening the guarded code.
