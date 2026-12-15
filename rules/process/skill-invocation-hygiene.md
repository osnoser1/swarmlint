---
id: process/skill-invocation-hygiene
kind: template
verdict: discourage
applies-to: [project-specific]
blocking: false
---

## Agent failure it prevents

Human-only workflows can be invoked implicitly when an agent should wait for an explicit request. Skill listings also consume context, with behavior varying by harness and version.

## Configuration

For skills intended only for explicit human invocation, consider `disable-model-invocation: true` in Claude skill frontmatter. In Codex `agents/openai.yaml`, nest `allow_implicit_invocation: false` under `policy:`. Explicit `/name` in Claude and `$skill` in Codex remain available. Retain implicit invocation for skills agents must choose autonomously. Optionally measure the complete listing and test routing in the actual harness.

Claude omits the description from context when model invocation is disabled. Codex documents the invocation policy but does not promise that it removes the skill from the listing. Codex CLI 0.176.0 and later list names and locations by default; `omit_skill_descriptions = false` restores descriptions.

## Message contract

Name the skill and the inconsistent invocation setting; specify the setting to change or document why autonomous invocation is required.

## Evidence

[Claude Code](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill) and [Codex](https://developers.openai.com/codex/skills/) document these invocation behaviors. [Trace mining and the inventory](../../research/docs-skills-agent-evidence.md) found sampled median listings of approximately 2.9k–6.3k tokens per turn, including global and plugin skills. The [pstack inventory](https://github.com/cursor/plugins/tree/main/pstack) listing was 292 bytes for 63 skills, versus 7,471 bytes for 45 skills in a sibling repo. These are different repositories, not a controlled intervention.

## Cost

The observed listings consume context every turn; estimates use four characters per token. Restricting invocation can prevent autonomous selection, so classify each skill by its actual trigger. The comparison did not measure routing accuracy or savings caused by changing the setting, and no check runtime was measured.

## Exceptions

Keep implicit invocation enabled for skills needed without a human request.
