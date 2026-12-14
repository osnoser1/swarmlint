---
id: template/guardrail-request
kind: template
verdict: discourage
applies-to: [any]
blocking: false
---

## Agent failure it prevents

An agent requests a new rule without a reproducible failure, measured cost, or a reason it belongs in reusable tooling. Maintainers must ask for that context before evaluating the request.

## Configuration

Offer [the guardrail request template](../../.github/ISSUE_TEMPLATE/guardrail-request.md) in the issue chooser for projects that accept guardrail proposals.

## Message contract

Ask for the agent failure, evidence and cost, scope, and an enforceable fix.

## Evidence

The template follows the [consumer contribution workflow](../../README.md) and adapts agent-orchestration's retro-finding issue pattern. The effect on issue triage time has not been measured.

## Cost

Three prompts per issue and no runtime check. Authors work in separate issues.

## Exceptions

Include the same information in an existing issue when a proposal is already tracked.

### Bypass

The template is advisory. An issue filed without it can still be triaged against the same three prompts.
