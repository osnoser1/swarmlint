---
id: process/skill-invocation-hygiene
kind: template
verdict: adopt
applies-to: [project-specific]
blocking: false
---

## Agent failure it prevents

Human-only skills occupy the always-loaded listing and compete with skills an agent can invoke.

## Configuration

For skills intended only for explicit human invocation, set `disable-model-invocation: true` in Claude skill frontmatter and `allow_implicit_invocation: false` in Codex `agents/openai.yaml`. Keep both settings consistent when supporting both harnesses. Retain model invocation for skills the agent must choose autonomously. Optionally measure the complete listing as an advisory budget, including descriptions and harness limits.

## Message contract

Name the skill and the inconsistent invocation setting; specify the setting to change or document why autonomous invocation is required.

## Evidence

[Trace mining and the inventory](../../research/docs-skills-agent-evidence.md) found listings of approximately 2.9k–6.8k tokens per turn. The [pstack inventory](https://github.com/cursor/plugins/tree/main/pstack) listing was 292 bytes for 63 skills, versus 7,471 bytes for 45 skills in a sibling repo. These are different repositories, not a controlled intervention.

## Cost

The observed listings consume context every turn; estimates use four characters per token. Restricting invocation can prevent autonomous selection, so classify each skill by its actual trigger. No check runtime was measured.

## Exceptions

Keep implicit invocation enabled for skills needed without a human request.
