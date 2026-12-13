---
id: ci/keep-main-validation
kind: ci
verdict: discourage
applies-to: [github-actions]
blocking: false
---

## Agent failure it prevents

Sharing one concurrency group across consecutive pushes to the default branch can cancel an earlier commit's validation and erase its CI result. Sharing a group within each pull request is useful because newer commits supersede earlier ones.

## Configuration

Set the group to include `github.run_id` on pushes to `refs/heads/main` and use the pull request number on PR events. Set `cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}`. Adapt the branch name to the project's default branch.

## Message contract

If a main-branch run is superseded, inspect the concurrency group in the workflow. Use a main-specific group with the run ID so each push can finish independently.

## Evidence

[GitHub documents that only one run per concurrency group can be pending by default](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency). The approach was also proposed in agent-orchestration #379. No cancelled main run was observed in the ten swarmready executions sampled in the audit. This entry records a precaution awaiting incident evidence.

## Cost

Two workflow configuration lines and no extra local process. The audit observed three PR cancellations after 6–9 s in its sample of twelve recent runs. Main pushes retain their full validation cost.

## Exceptions

Apply this to validation workflows. Deployments may need their own queue and serialization policy.
