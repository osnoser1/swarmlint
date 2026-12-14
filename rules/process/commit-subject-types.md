---
id: process/commit-subject-types
kind: check
verdict: discourage
applies-to: [any]
blocking: true
---

## Agent failure it prevents

A squash lands with a subject whose type differs from the repository's chosen Conventional Commit types.

## Configuration

Leave `SWARMREADY_COMMIT_TYPES` unset unless the repository has adopted a type policy. To opt in, set that environment variable (or Actions repository variable) to a comma-separated list such as `fix,feat`. Run `node tools/commit-subject.ts --commit-range <base>..<head> --pr-title=<title>` on pull requests. For GitHub squash merges with `COMMIT_OR_PR_TITLE`, the check uses the sole commit's subject or, for multiple commits, the PR title.

## Message contract

Give an allowed subject format and say whether to edit the PR title or reword the single commit.

## Evidence

The [Conventional Commits specification](https://www.conventionalcommits.org/en/v1.0.0/) defines the format. The effect of requiring types on review time or landing-queue evictions is unmeasured.

## Cost

The opt-in check matches one subject using the commit range already read for the default guard. It emits one line for a type violation and requires no shared configuration file in the repository.

## Exceptions

Git-style `Revert "..."` and `Reapply "..."` subjects pass. Use a different configuration when the merge method selects the subject differently.

### Bypass

Renaming an intermediate commit cannot satisfy the type check. For a multi-commit PR, change the title that GitHub will use. For a single-commit PR, reword the commit itself.
