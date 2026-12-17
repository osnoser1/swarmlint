---
id: process/worktree-retire-command
kind: template
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

Raw checkout deletion can leave owned services and volumes behind or discard
ignored evidence. An optional command alone does not ensure cleanup.

## Configuration

Provide one repository retire command that releases all checkout-owned
resources, including volumes, then removes the checkout. Stop or pause keeps
volumes; retire removes them unless an explicit preserve flag is passed. Have the
landing queue call it when a PR merges, as described in
[worktree-owned-resources](worktree-owned-resources.md).

Declare ignored path classes with generic defaults: disposable files are
removed; local configuration copied from the primary checkout, such as
`.env*`, is removed; evidence globs require export before retirement. For
unknown ignored paths, apply a configurable size threshold and refuse removal
above it until the files are exported or classified. The repository must define
its actual patterns, threshold, export command and classification command.
Never infer that an evidence path is disposable merely because it is small.
Support retirement when the checkout's Git admin directory is missing, using
recorded ownership and a verified checkout path.

An optional raw-delete hook is defense in depth, not the retirement mechanism.
Install it across applicable harnesses without an inline escape; discourage
relying on it until bypass and coverage counts are measured.

## Message contract

On refusal, emit one stderr line naming the path and the exact configured
export or classification command, then exit nonzero. For example, if the repo
provides `repo evidence export` and `repo retire classify`, respectively:
`retire: evidence at <path>. Run repo evidence export <path>.`
`retire: unknown large path <path>. Run repo retire classify <path>.`
Other failures likewise name the exact retry or repair command on one line.

## Evidence

The [evidence summary](../../research/worktree-lifecycle-agent-evidence.md)
and issue #279 record 54/58 and 35/35 successful retirements in two sibling repos, with four
failures from missing Git administration. The first command preserved volumes,
so its success does not establish volume cleanup. An optional retire CLI was
used in 231/449 sessions; 218 used raw removal. These observations support the
capability and its automatic invocation, not each proposed safety feature.

## Cost

The operator run had 4/58 failures and no per-call timings. Of 115 finished
worktrees, 111 had ignored paths outside a disposable filter, so blanket refusal
would have imposed frequent intervention. The three classes, threshold and
missing-admin recovery have no measured effect or runtime yet; evaluate them
before treating their design as proven. This documentation change adds no lint
rule; one lint run took 0.95 s before and 0.88 s after (−0.07 s; single runs, subject to noise).

The shared-admin lookup for [#451](https://github.com/swarm-ax/swarmready/issues/451)
starts one Node child per batch of up to 64 registrations, and the child runs
one `git rev-parse --absolute-git-dir` per found checkout. Over 21
registrations (20 linked checkouts with 0, 1 and 5 locked), 31 alternating
`worktree inventory --json` runs after two warm-ups on 32 CPUs compared main
with three steps of this change: the parent alone (the child's answer
replayed), the child without Git, and the full lookup. At load average 38
falling to 23, the paired median cost was +63.7, +45.3 and +43.6 ms: +0.5 to
+4.9 ms in the parent, +23.4 to +24.5 ms for the child without Git, and +21.1
to +28.4 ms for 21 Git calls, 1.0 to 1.4 ms each. At load average 38 to 48,
the mean cost was +151.3, +108.7 and +83.0 ms, of which −2.6 to +14.9,
+36.6 to +54.1 and +38.3 to +82.3 ms per step; means add up exactly. An
empty supervised Node child took 23.5 to 36.5 ms across these runs. The cost
is process start-up, so it grows with host load and with the number of
registrations. Medians of five alternating pairs at load average 36:
`pnpm check` 1.131 s on main and 1.152 s here, `pnpm lint` 2.690 s and
2.704 s; the change adds no lint rule.

## Exceptions

Preserve volumes only on explicit request, retaining their ownership records.
A hook alone remains discouraged until measured bypass coverage includes harness
cleanup and its operational cost.

## Bypass

Exercise retirement with evidence, unknown large files, copied config, volumes,
and a missing Git admin directory; verify export or classification is required
where applicable and preserved volumes retain ownership. Attempt raw deletion
through every active harness and inspect resources and hook coverage. A skipped
export, deleted evidence, or orphaned resource fails the probe.
