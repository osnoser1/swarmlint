# Oxlint type-check coverage experiment

At commit `41934ab8ca4a369bc30cbf77b0418a27fdd0219f`, on Linux, the locked tools were pnpm 12.29.0, Node 26.15.0 (the pnpm-managed runtime), Oxlint 1.97.0 and tsrs 7.1.0-rc.3 (compiler version 7.1.1-rc). Install with `pnpm install --frozen-lockfile`. The root `tsconfig.json` includes `**/*.ts`; the root Oxlint config extends the source preset, enables `typeCheck`, and ignores `packages/swarmready/dist/`. `pnpm lint` invokes `oxlint --deny-warnings --format=agent .` plus repository-specific checks.

## File coverage

Run from the repository root, before building generated outputs:

```sh
pnpm exec tsrs --noEmit --listFilesOnly > /tmp/tsrs-files.txt
pnpm exec oxlint --debug files . > /tmp/oxlint-files.txt
python3 - <<'PY'
from pathlib import Path
root = Path.cwd()
program = {str(Path(line).relative_to(root)) for line in Path('/tmp/tsrs-files.txt').read_text().splitlines() if line.startswith(str(root) + '/') and '/node_modules/' not in line}
linted = set(Path('/tmp/oxlint-files.txt').read_text().splitlines())
print('program', len(program), 'linted', len(linted))
print('program only:', sorted(program - linted))
print('lint only:', sorted(linted - program))
PY
```

The program had 479 files including dependencies and compiler libraries; 127 were project files. Oxlint selected the same 127: 82 under `tools/` and 45 under `packages/swarmready/src/`, including 53 test files. Both set differences were empty. There were no project `.d.ts`, `.mts`, `.cts`, or JavaScript files in the program; `checkJs` was not enabled. The excluded `dist` directory had not been built. These results describe this checkout, not other projects or future files.

## Seeded diagnostics

In a scratch copy of that commit, with dependencies linked and a Git repository initialized, append `const parityProbe: number = "parity-error";` to each file in turn, restore the file between runs, and run the former `typecheck` script (`tsrs --noEmit`) and `pnpm lint`. Both reported `TS2322: Type 'string' is not assignable to type 'number'` for `tools/check.ts`, `packages/swarmready/src/index.ts`, and `packages/swarmready/src/index.test.ts`. The exit codes were respectively 2 and 1 for each probe. Both also reported unused-variable diagnostics for the probe.

As there was no project declaration file, add `parity-probe.d.ts` containing `declare const parityDeclaration: MissingParityType;` and repeat. Both commands reported `TS2304: Cannot find name 'MissingParityType'` (exit 2 and 1 respectively); `pnpm exec oxlint --debug files .` also listed the declaration. These are representative probes, not a proof that all possible compiler diagnostics are identical.

## Timing

After one warm-up of each command on the unmodified commit, run seven paired iterations using `time.perf_counter()`, alternating command order and discarding output. All runs exited 0. Wall-clock seconds:

| Pair   | `pnpm lint` | the former `typecheck` script (`tsrs --noEmit`) |
| ------ | ----------: | ----------------------------------------------: |
| 1      |       0.842 |                                           0.306 |
| 2      |       0.954 |                                           0.371 |
| 3      |       0.829 |                                           0.298 |
| 4      |       0.854 |                                           0.300 |
| 5      |       0.873 |                                           0.303 |
| 6      |       0.833 |                                           0.295 |
| 7      |       0.837 |                                           0.296 |
| Median |       0.842 |                                           0.300 |

These measure separate commands, not the wall-clock saving of the parallel local gates. The `tsrs` dependency remains necessary for the package build (`tsrs -p tsconfig.build.json`); the experiment does not establish whether Oxlint itself needs that package.

The catalog wording changes do not alter executable lint rules or presets. A second warm set of seven `pnpm lint` runs after those wording and gate edits took 0.864, 0.877, 0.900, 0.876, 0.906, 0.894 and 0.845 seconds (median 0.877 seconds, +0.035 seconds versus the earlier median). These sets were not interleaved, so the difference also includes run-to-run and environment variation.
