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
starts one Node child per batch of up to 64 registrations. Over 20 linked
checkouts with 0, 1 and 5 locked, 31 alternating `worktree inventory --json`
runs after two warm-ups added a median paired 20.0, 21.8 and 18.3 ms per
inventory, at load average 24 on 32 CPUs. An unpaired series gave +24.0,
+28.3 and +31.2 ms between medians. Locking more checkouts in one batch adds
no measurable cost. Medians of five alternating pairs: `pnpm check` 0.405 s
before and 0.397 s after, `pnpm lint` 1.060 s before and 1.035 s after; the
change adds no lint rule.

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
