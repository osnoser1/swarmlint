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

Guard the package tree and its build and staging inputs. Read additional `guarded_paths` from the base commit. Compare the proposed merge tree with its first parent in PR CI, or resolve a merge base for local checks. Require a new fragment with a version bump and user-facing Markdown bullets of at least three words each, or an explicit skip reason. Reject placeholders and HTML comments in release notes. Generate each package release from its highest pending bump and consume that package's fragments together. Automate release generation against the current base where possible, and regenerate when the base advances. Long-open release PRs can clash with fragment changes.

Swarmready ports the agent-orchestration design to TypeScript. See [RELEASING.md](../../RELEASING.md) for package selection, branch-slug filenames, the local check, and release preparation. In 0.x, a breaking change increments the minor version, as in 0.2.0.

At the workspace root, Swarmready excludes known lint, formatting, test, and check scripts and pinned development dependencies. The lockfile check retains package and build dependencies, including shared transitive resolutions and optional platform packages, plus pnpm bootstrap and installation settings. Unrecognized dependency resolutions keep the whole lock document guarded.

See [instructions to tooling](instructions-to-tooling.md) for adoption conditions and evidence limits.

## Message contract

Report a single line naming the affected path. Tell the author which command creates a missing fragment, stages an unstaged fragment, restores a pending fragment, or regenerates the changelog.

## Evidence

Agent-orchestration recorded four rebases in one day (#165, across PRs #157, #158, #160, and #162) and two releases with missing changelog entries (#164). It introduced changelog fragments in [PR #166](https://github.com/swarm-ax/agent-orchestration/pull/166). The [replay](../../research/docs-skills-agent-evidence.md) counted 289 commits touching fragments after migration, with no evaluable concurrent fragment pairs; this does not measure a conflict rate; ten delete/modify conflicts in [mattpocock/skills](https://github.com/mattpocock/skills) involved long-open release PRs. In a Swarmready Git fixture, branches `topic/a` and `topic-a` normalized to the same slug and merged their generated fragments without a text conflict. In another fixture, the check caught a missing PR fragment after the base had advanced with its own fragment.

## Cost

Successful checks emit zero tokens. These medians include Node startup and Git across 20 interleaved runs per version with both packages present.

| Fixture                                                       |     Main | Before lockfile cache | With lockfile cache |
| ------------------------------------------------------------- | -------: | --------------------: | ------------------: |
| Package change with one staged fragment                       |  63.7 ms |               68.3 ms |             67.0 ms |
| Pinned root test dependency bump in the two-document lockfile | 109.6 ms |              130.9 ms |            109.5 ms |

Counts use `o200k_base`, short fixture paths, and exclude the trailing newline. A missing fragment used 46 tokens, an unstaged fragment 28, an inherited edit 92, an inherited removal 58, a hand-edited changelog 35, and a stale release 39. Ambiguous package inference with no changed paths used 57 tokens, `--base` with `--package` used 31, and a skip cleanup spanning both packages used 53. Release preparation printed five tokens. Repeating preparation from the same inputs produced a byte-identical diff. Normal package PRs add no dependency or shared file.

## Exceptions

A PR can add its own `bump: skip` fragment with a reason of at least three words when a package change needs no release note. Reviewers assess that reason with the code change.

## Bypass

The check counts only newly added, tracked fragments relative to the base and includes package-file deletions. It rejects edits to or removal of inherited fragments, including lowering the bump or changing it to skip. It accepts changelog and version changes only when they exactly match the release generated from all pending fragments for that package. A release that matches only the fragments consumed before the base advanced must be regenerated. Reviewers verify summaries and skip reasons and keep package path coverage and root tooling exclusions aligned with the release build.
