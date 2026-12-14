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

## Inheritance and compiler-option probes

The following scratch experiment uses the same pinned packages and runs from this repository after installation. It creates a separate project; the symlinks provide only the installed `tsrs` package and its type-aware runner. It does not alter the repository. The config tested by Oxlint extends `config/base.json`; only that extended file enables `typeCheck`.

```sh
repo=$PWD
probe=$(mktemp -d)
mkdir -p "$probe/node_modules/.bin" "$probe/config"
ln -s "$repo/node_modules/tsrs" "$probe/node_modules/tsrs"
ln -s "$repo/node_modules/tsrs/bin/tsrs-lint" "$probe/node_modules/.bin/tsrs-lint"
cat > "$probe/tsconfig.json" <<'JSON'
{"compilerOptions":{"strict":true,"noUnusedLocals":true,"noUnusedParameters":true,"noImplicitReturns":true,"noFallthroughCasesInSwitch":true,"noImplicitOverride":true,"allowUnreachableCode":false,"noPropertyAccessFromIndexSignature":true,"noEmit":true},"include":["*.ts"]}
JSON
cat > "$probe/config/base.json" <<'JSON'
{"options":{"typeAware":true,"typeCheck":true}}
JSON
cat > "$probe/.oxlintrc.json" <<'JSON'
{"extends":["./config/base.json"]}
JSON
cat > "$probe/probe.ts" <<'TS'
export function unusedParameter(unused: number) { return 1; }
export function unusedLocal() { const unused = 1; return 1; }
export function missingReturn(x: boolean): number { if (x) return 1; }
export function fallthrough(x: number) { switch (x) { case 1: x++; case 2: return x; } }
class Base { method() {} }
export class Derived extends Base { method() {} }
export function unreachable() { return; console.log('unreachable'); }
export function indexSignature(x: { [key: string]: string }) { return x.key; }
export const mismatch: number = 'error';
TS
cd "$probe"
"$repo/node_modules/.bin/tsrs" --noEmit --pretty false
node "$repo/node_modules/oxlint/bin/oxlint" --format=agent probe.ts
```

The commands exited 2 and 1 respectively. Both emitted the same compiler diagnostics at the same positions (Oxlint also emitted lint warnings):

| Position | Code   | Diagnostic                                                                                           |
| -------- | ------ | ---------------------------------------------------------------------------------------------------- |
| 1:33     | TS6133 | `'unused' is declared but its value is never read.` (parameter)                                      |
| 2:39     | TS6133 | `'unused' is declared but its value is never read.` (local)                                          |
| 3:44     | TS2366 | Function lacks ending return statement and return type does not include `undefined`.                 |
| 4:17     | TS7030 | Not all code paths return a value.                                                                   |
| 4:55     | TS7029 | Fallthrough case in switch.                                                                          |
| 6:37     | TS4114 | This member must have an `override` modifier because it overrides a member in the base class `Base`. |
| 7:41     | TS7027 | Unreachable code detected.                                                                           |
| 8:73     | TS4111 | Property `key` comes from an index signature, so it must be accessed with `['key']`.                 |
| 9:14     | TS2322 | Type `string` is not assignable to type `number`.                                                    |

For a second inheritance probe, copy `config/base.json` to `node_modules/pre/base.json` and set the root config to `{"extends":["./node_modules/pre/base.json"]}`. The same Oxlint command still emitted TS2322 and exited 1. Conversely, placing `{"options":{"typeCheck":true}}` in `nested/.oxlintrc.json` and linting `nested/probe.ts` caused Oxlint to reject the nested option and instruct moving it to the root configuration. Thus an extended config can provide the option; a nested config cannot.

After removing both `node_modules/tsrs` and `node_modules/.bin/tsrs-lint` from the scratch project, the same Oxlint command exited 1 with `Failed to find type-aware linter executable. You may need to add the tsrs or oxlint-tsgolint package to your project?` The repository retains `tsrs` for this runner as well as its build. Another compatible runner could satisfy Oxlint instead.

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

These measure separate commands, not the wall-clock saving of the parallel local gates. The `tsrs` dependency remains necessary for the package build (`tsrs -p tsconfig.build.json`) and supplies the type-aware runner used by Oxlint in this installation.

The catalog wording changes do not alter executable lint rules or presets. A second warm set of seven `pnpm lint` runs after those wording and gate edits took 0.864, 0.877, 0.900, 0.876, 0.906, 0.894 and 0.845 seconds (median 0.877 seconds, +0.035 seconds versus the earlier median). These sets were not interleaved, so the difference also includes run-to-run and environment variation.

## Preset type-check cost

At commit `2f3e6da`, with the generated presets enabling `typeCheck`, Oxlint 1.97.0 and tsrs 7.1.0-rc.3 were measured on Linux using the installed Node 26.15.0 runtime. Two root configurations differed only in `options.typeCheck`; both used the source node-cli preset and the repository's normal ignores and rules. A separate temporary consumer used the built base preset, a strict `tsconfig.json`, one clean TypeScript file, the same runner, and an explicit `node_modules` ignore. The timed command was `node node_modules/oxlint/bin/oxlint --format=agent --config <config> .` (with the equivalent absolute executable in the consumer). After one warm-up per configuration, seven pairs alternated order. All timed runs exited 0 with zero diagnostics in either configuration.

| Pair   | Repository off (s) | Repository on (s) | Consumer off (s) | Consumer on (s) |
| ------ | -----------------: | ----------------: | ---------------: | --------------: |
| 1      |              0.278 |             0.284 |            0.112 |           0.111 |
| 2      |              0.275 |             0.287 |            0.111 |           0.112 |
| 3      |              0.280 |             0.283 |            0.109 |           0.112 |
| 4      |              0.277 |             0.272 |            0.108 |           0.110 |
| 5      |              0.279 |             0.273 |            0.106 |           0.108 |
| 6      |              0.287 |             0.272 |            0.112 |           0.109 |
| 7      |              0.273 |             0.282 |            0.111 |           0.112 |
| Median |              0.278 |             0.282 |            0.111 |           0.111 |

The median delta was +0.004 s in the repository and 0.000 s in the minimal consumer; these small differences are within run-to-run variation and do not predict costs for larger projects. Changing the consumer file to `export const answer: number = "wrong";` produced zero diagnostics and exit 0 with typeCheck off, versus one TS2322 diagnostic and exit 1 with it on. These probes do not establish complete compiler coverage; in particular, ignored files are not type-checked by lint.
