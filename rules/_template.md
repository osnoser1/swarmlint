---
id: <tool>/<rule-name>          # e.g. typescript/no-explicit-any, or swarmlint/require-suppression-reason
verdict: adopt | discourage | avoid
applies-to: [typescript]        # languages or frameworks
blocking: true | false          # fails CI (exit 1) or advises
---

## Agent failure it prevents
One paragraph: what an agent does without this rule, and why it hurts parallel work.

## Configuration
The exact config (oxlint, plus ESLint or angular-eslint if needed), with options.

## Message contract
What the diagnostic must say: the location, what fails, and the admissible alternative or exact command.

## Evidence
Links to sources: papers, vendor guidance, or anonymized incidents with numbers.

## Cost
Measured violations when adopted in a real codebase, and runtime cost if any.

## Exceptions
When an inline suppression is allowed, and the reason it must carry.
