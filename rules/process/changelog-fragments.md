---
id: process/changelog-fragments
kind: check
verdict: adopt
applies-to: [project-specific]
blocking: true
---

## Agent failure it prevents

Parallel package PRs can conflict over the same version or changelog entry, and a rebase can drop release notes. One file per change lets each PR record its impact where the change is reviewed.

## Configuration

Set the package paths that require a fragment. Compare the proposed merge tree with its first parent in PR CI, or resolve a merge base for local checks. Require a new fragment with a version bump and a user-facing note, or an explicit skip reason. Generate the release from the highest pending bump and consume the fragments together.

Swarmready ports the agent-orchestration design to TypeScript. Use `pnpm changes:add <bump> <section> <summary>` to generate a branch-slug filename with a UUID suffix, `node tools/release-fragments.ts --base origin/main` to check locally, and `node tools/release-fragments.ts --prepare` to generate a release from a clean checkout. In 0.x, a breaking change increments the minor version, as in 0.2.0.

## Message contract

Report a single line naming the affected path. Tell the author which command creates a missing fragment, stages an unstaged fragment, restores a pending fragment, or regenerates the changelog.

## Evidence

Agent-orchestration recorded four rebases in one day (#165, across PRs #157, #158, #160, and #162) and two releases with missing changelog entries (#164). It introduced changelog fragments in PR #166. In a Swarmready Git fixture, branches `topic/a` and `topic-a` normalized to the same slug and merged their generated fragments without a text conflict. In another fixture, the check caught a missing PR fragment after the base had advanced with its own fragment.

## Cost

Five runs of the Swarmready fixture's successful check took 0.049–0.051 s each, including Node startup and Git, with zero output tokens. The missing-fragment line used 40 tokens, the hand-edit line 54, and the unstaged-fragment line 78. Inherited-fragment diagnostics used 105–127 tokens, including the restore command and exact base commit. Counts use `o200k_base` and fixture paths. Release preparation took 0.044 s and printed six tokens. Repeating preparation from the same inputs produced a byte-identical diff. Normal package PRs add no dependency or shared file.

## Exceptions

A PR can add its own `bump: skip` fragment with a reason of at least three words when a package change needs no release note. Reviewers assess that reason with the code change.

### Bypass

The check counts only newly added, tracked fragments relative to the base and includes package-file deletions. It rejects edits to or removal of inherited fragments, including lowering the bump or changing it to skip. It accepts changelog and version changes only when they exactly match the generated release and the consumed fragments are removed. Reviewers verify summaries and skip reasons and keep package path coverage aligned with published inputs.
