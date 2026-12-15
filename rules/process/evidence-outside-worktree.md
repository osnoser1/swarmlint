---
id: process/evidence-outside-worktree
kind: template
verdict: discourage
applies-to: [any]
blocking: false
---

## Agent failure it prevents

Evidence stored in an ignored checkout path can disappear with the checkout,
or block retirement indefinitely. Secrets directories can mix copied config
with archives that need different retention.

## Configuration

For a trial, provide a per-repository evidence store outside every worktree,
keyed by PR or branch, with explicit retention and separate from secrets
directories. Export evidence before invoking the
[retire command](worktree-retire-command.md). Protect the store according to
the evidence's sensitivity and make retention and export discoverable.

Discourage making this store a mandatory repository-wide gate until its effect,
export reliability, storage and maintenance costs are measured. Compare lost
or held evidence and operator effort before and after a trial.

## Message contract

If export fails, emit one stderr line identifying the evidence path and the
exact retry command, then exit nonzero. For a repository providing this command:
`evidence: export failed for <path>. Run repo evidence export <path>.`

## Evidence

The [evidence summary](../../research/worktree-lifecycle-agent-evidence.md)
records seven held worktrees, one with 43 GB of dumps, and a directory mixing
copied configuration with archived evidence. These are costs of the current
arrangement, not measurements of an external store. No such store was evaluated.

## Cost

Retention consumes storage and export adds time; neither cost nor the effect
of this proposed store has been measured. This documentation change adds no
lint rule; one lint run took 0.95 s before and 0.88 s after (−0.07 s; single runs, subject to noise).

## Exceptions

Keep evidence under the source system's required retention and access controls.
An external store does not replace those requirements.

## Bypass

Export a trial artifact, retire its checkout, and verify retrieval by PR or
branch, retention and separation from secrets. A missing artifact, an expired
artifact retained past policy, or secret material in the evidence store fails
the probe.
