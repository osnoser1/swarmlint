# @swarm-ax/swarmready-tools

Shared CLI for concurrent agent workflows on Linux and macOS with Node.js 22.17 or later.

After publication, install with `npm install -g @swarm-ax/swarmready-tools`.
Run `swarmready schema` to discover tools or `swarmready help evidence --json`
for machine-readable help. The alias `swarmready-evidence --help` opens the same help.

## Durable evidence

Import `createEvidenceStore` from `@swarm-ax/swarmready-tools/evidence`. Supply
a sensitivity `policy` that refuses prohibited paths or streamed content.
Use a private local filesystem outside Git worktrees and a single PID namespace.
Close every writer before the `withDurableRun` producer resolves. For `putFiles`,
pass `baseDir` to preserve relative paths. Without it, each input starts at its
basename. Directories recurse and overlapping file paths are refused.

Use a fresh idempotency key for each distinct request. A retry matches the
operation, resolved source and actor, producer, pin, limits, error handling,
extensions, approval and input paths. Keep keyed producer results JSON-safe
and free of sensitive data. A live reservation returns `EVIDENCE_IN_PROGRESS`.

The day pointer precedes the atomic publish rename. A crash may leave an
unpublished day pointer or a published run missing other pointers. Reconciliation
will remove stale pointers and rebuild missing indexes in the maintenance
work tracked by [#401](https://github.com/swarm-ax/swarmready/issues/401).

## Development

Add one lowercase module per tool in `src/tools/` with `schema` and `run` exports.
Build, test, lint and `pnpm check:native` generate the sorted static registry.
To add an alias, add `src/aliases/<tool>.ts` and a `swarmready-<tool>` bin that
points at `./dist/aliases/<tool>.js`. pnpm installs bins as shims that hide the
invoked name, so only native links may rely on it.

`pnpm check:native` runs `scriptc coverage` with Node islands off on every
compiled `bin` and `exports` target and on each `native-*probe.ts`, and rejects
blockers and Node divergences. A new entry point joins the gate through
`package.json`. To run the linked smoke tests, put Clang on PATH and run
`pnpm --filter @swarm-ax/swarmready-tools exec node native-smoke.ts` from the workspace root.
