---
id: process/skill-progressive-disclosure
kind: template
verdict: discourage
applies-to: [project-specific]
blocking: false
---

## Agent failure it prevents

A skill that loads every branch and reference on invocation makes agents process instructions irrelevant to the task.

## Configuration

Consider keeping common steps and completion criteria in `SKILL.md`. Point each conditional branch to the owning `references/` section or `scripts/` command, using stable headings and explicit triggers. Check pointers when targets move. Measure the loaded path as an advisory signal, not a universal blocking size cap.

## Message contract

Name the branch and the missing or broken pointer; point to the owning reference or script.

## Evidence

[Trace mining](../../research/docs-skills-agent-evidence.md) observed full skill loads in 86%–100% of the measured access modes. [SkillsBench](https://arxiv.org/abs/2602.12670) found compact and standard skills more effective than comprehensive manuals in its evaluated tasks; it measures skill size, not the effect of moving content into references or scripts, and does not establish a fixed size threshold.

## Cost

The observed full skill loads spend the body on each invocation. References were accessed in 0.4% of Claude sessions via `Read`; Codex shell reads were 57.3% full and 42.7% windowed. The study did not measure the adoption cost or whether infrequent reference reads missed needed information. Splitting adds pointer maintenance and can hide necessary context behind a weak trigger; no runtime cost was measured.

## Exceptions

Keep material used by every branch in the skill. Inline a reference when routing it would obscure a required step.
