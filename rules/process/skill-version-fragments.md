---
id: process/skill-version-fragments
kind: template
verdict: adopt
applies-to: [project-specific]
blocking: false
---

## Agent failure it prevents

Independent skill changes conflict when every PR edits the same frontmatter version.

## Configuration

Record changes in per-PR [changelog fragments](changelog-fragments.md). Derive the released version during release preparation rather than changing a mutable `version:` in `SKILL.md` on each PR. Keep release metadata required by a harness in generated release outputs.

## Message contract

Name the mutable version and direct the author to add a release fragment instead.

## Evidence

[Agent-orchestration #166](https://github.com/swarm-ax/agent-orchestration/pull/166) introduced fragments; [the replay](../../research/docs-skills-agent-evidence.md) found 22 conflicts in 22 concurrent pairs before the change and zero afterwards.

## Cost

Twenty of the 22 prior conflicts involved only the version line. After the change, 289 commits touched fragments; no concurrent fragment pairs were evaluable, so this does not establish a measured conflict rate. Release preparation and fragment storage remain necessary; its runtime in a Swarmready fixture was 0.055 seconds.

## Exceptions

A release generator can write version metadata when an external consumer requires it; feature PRs still use independent fragments.
