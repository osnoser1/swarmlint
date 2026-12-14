---
id: knip/production-dead-code
kind: check
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent removes the last production caller but leaves a dead module, export, or dependency reachable only from tests.

## Configuration

Run `pnpm exec knip --production` from the workspace root. Mark production entry and project globs using Knip's `!` suffix where the configuration needs explicit patterns. Keep the normal Knip pass when test and tooling dead code also matters.

## Message contract

Name the unused file, export or dependency. Remove the unused item, connect it to the intended production entrypoint, or correct the Knip entry configuration for a genuine dynamic consumer.

## Evidence

[Knip production mode](https://knip.dev/features/production-mode). [t3code's package scripts](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/package.json) include a production-mode pass, using a preprocessor for generated schemas. [Engine backlog](https://github.com/swarm-ax/agent-orchestration/issues/599). A sibling repo’s desktop renderer audit found five exports used only by tests after adding `knip --production` (#667). Its web app audit kept both modes and declared dynamic tool entries Knip could not infer (#671).

## Cost

Knip 6.53.0 flagged 6 candidate files in a production-only probe of agent-orchestration `92b121a`, using `src/cli.ts` as the sole production entrypoint. That scope tests the CLI and can omit other real consumers. Probe wall time: 4.51 s (one cold run). In [t3code #49847](https://github.com/pingdotgg/t3code/pull/49847), an unconditional general pre-commit Knip pass cost about 10 s per commit and found two findings across 703 commits with a Knip pass in the preceding 15 minutes. This measurement is for that general pass, not production-only Knip.

## Exceptions

Declare real dynamic entrypoints using the narrowest supported config pattern. Check references before deleting a reported file so a lint repair preserves the feature.
