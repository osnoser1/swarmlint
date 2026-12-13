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

Include `github.run_id` in the concurrency group for each default-branch push. Use the pull request number to group runs for each PR and the merge group ref to group runs for each `merge_group` event. Use distinct group prefixes for each event and set `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. If the branch uses a merge queue, enable `merge_group` for every workflow that reports a required check.

## Message contract

If a main-branch run is superseded, inspect the concurrency group in the workflow. Use a main-specific group with the run ID so each push can finish independently.

## Evidence

[GitHub documents that only one run per concurrency group can be pending by default](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency). The `discourage` verdict recommends avoiding a shared group for default branch validation based on this documented behavior. It records a precaution without an observed incident.

## Cost

Two workflow configuration lines and no extra local process. Main pushes retain their full validation cost.

## Exceptions

Apply this to validation workflows. Deployments may need their own queue and serialization policy.
