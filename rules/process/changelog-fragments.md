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

Set the package paths that require a fragment and compare the PR with its base. Require a newly added fragment with a version bump and a user-facing note, or an explicit skip with a reason. Use a slug unique to the change. Generate the release from the highest pending bump and consume the fragments in the release commit.

Swarmready runs `node tools/release-fragments.ts --base <commit>` in PR CI and `node tools/release-fragments.ts --prepare` when preparing a release. For multi-package release planning, evaluate [Changesets](https://github.com/changesets/changesets).

## Message contract

Name the path and the missing or invalid input. Tell the author how to create or repair a fragment or which command generates the release files.

## Evidence

A sibling repo recorded four rebases in one day (#165, across PRs #157, #158, #160, and #162) and two releases with missing changelog entries (#164). It introduced changelog fragments in PR #166. In a Swarmready Git fixture, two branches each added a package change and their own fragment. Both merged without a text conflict.

## Cost

The Swarmready fixture check took 0.06–0.07 s wall time across five shell invocations, including Node startup and Git. Success emits no output. Each failure emits one actionable line. A simulated package PR without a fragment failed, and two runs on the same release inputs produced byte-identical diffs. The check adds no dependency or shared file to normal package PRs.

## Exceptions

A `bump: skip` fragment requires a reason when a package change needs no release note. Reviewers assess that reason with the code change.

### Bypass

The check counts only new fragments relative to the PR base, includes package-file deletions, and rejects manual version or changelog changes unless they exactly match the generated release. It also rejects removal of pending fragments outside a generated release. A reviewer must verify the substance of the summary or skip reason and keep package path coverage aligned with the published inputs.
