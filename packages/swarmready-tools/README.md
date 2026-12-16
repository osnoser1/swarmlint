# @swarm-ax/swarmready-tools

Shared CLI for concurrent agent workflows on Linux and macOS with Node.js 22.17 or later.

After publication, install with `npm install -g @swarm-ax/swarmready-tools`.
Run `swarmready schema` to discover tools or `swarmready help evidence --json`
for machine-readable help. The alias `swarmready-evidence --help` opens the same help.

Evidence storage is pending [#400](https://github.com/swarm-ax/swarmready/issues/400).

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
