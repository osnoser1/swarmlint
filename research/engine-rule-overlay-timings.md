# Engine rule overlay timings

The comparison used the agent-orchestration engine at commit `92b121ae514b77c825a607b153b11e41a030df85`, Node 26.15.0, Oxlint 1.97.0, and the engine's frozen dependencies, including tsrs. The overlay set 42 rule IDs to `"error"` with default rule options on top of the engine's configuration. It kept the base type-aware settings and analyzed the same 27 files in both configurations.

| Configuration                     | Median wall time | Findings |
| --------------------------------- | ---------------: | -------: |
| Engine base                       |         223.8 ms |        0 |
| Engine with 42 candidate settings |         236.2 ms |      356 |

The first run's median of the 11 within-pair differences was **+18.0 ms**. Running the published procedure again with dependencies installed reproduced the same file and finding counts and gave **−3.3 ms** (202.6 ms base and 185.8 ms overlay). Each invocation used one thread. Wall time includes process startup and type resolution. The direction varied between runs, so the aggregate cannot establish a stable difference or assign a cost to an individual rule.

An independent review rerun without `engine/node_modules` measured a paired median of **+3.8 ms**. Dependency availability changes the resolution work in a type-aware run. The procedure below uses frozen engine dependencies and reproduces the configuration and the file and finding counts. The timing delta is within run-to-run noise. Report the dependency-free result separately.

## Reproduce the paired comparison

From the swarmready checkout, set `ENGINE_REPO` to a local agent-orchestration checkout containing the pinned commit. The benchmark uses its own exported engine tree. The original catalog revision supplies the candidate IDs, so catalog changes require no update to a shared list.

```sh
benchmark_dir=$(mktemp -d)
catalog_revision=f7273cf3e4a5d004bb662548284f9b2d4f7df044
engine_revision=92b121ae514b77c825a607b153b11e41a030df85

git grep -l -E 'in one combined-rule run on|The updated `--debug timings` profile' \
  "$catalog_revision" -- rules |
  while IFS= read -r rule_file; do
    git show "$rule_file" | sed -n '2s/^id: //p'
  done > "$benchmark_dir/candidates.txt"

mkdir "$benchmark_dir/engine"
git -C "$ENGINE_REPO" archive "$engine_revision:engine" | tar -x -C "$benchmark_dir/engine"
pnpm -C "$benchmark_dir/engine" install --frozen-lockfile

env -u AI_AGENT -u CLAUDECODE pnpm -C "$benchmark_dir/engine" exec node \
  --input-type=module - "$benchmark_dir/candidates.txt" <<'JS'
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const rules = readFileSync(process.argv[2], "utf8").trim().split("\n");
assert.equal(new Set(rules).size, 42);
const base = ".oxlintrc.json";
const overlay = ".benchmark-aggregate.json";
const config = JSON.parse(readFileSync(base, "utf8"));
for (const id of rules) config.rules[id] = "error";
writeFileSync(overlay, JSON.stringify(config));

const median = (samples) => samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
const samples = { [base]: [], [overlay]: [] };
const differences = [];
const scope = {};

for (let pair = 0; pair < 12; pair++) {
  const order = pair % 2 ? [overlay, base] : [base, overlay];
  const elapsed = {};
  for (const configPath of order) {
    const start = performance.now();
    const lint = spawnSync(
      "./node_modules/.bin/oxlint",
      ["--threads", "1", "--type-aware", "--debug", "timings", "-f", "json", "-c", configPath, "."],
      { encoding: "utf8" },
    );
    elapsed[configPath] = performance.now() - start;
    assert.ok(lint.status === 0 || lint.status === 1, lint.stderr);
    const data = JSON.parse(lint.stdout);
    scope[configPath] = { files: data.number_of_files, findings: data.diagnostics.length };
  }
  if (pair === 0) continue;
  for (const configPath of order) samples[configPath].push(elapsed[configPath]);
  differences.push(elapsed[overlay] - elapsed[base]);
}

console.log(JSON.stringify({
  scope,
  baseMedianMs: median(samples[base]),
  overlayMedianMs: median(samples[overlay]),
  pairedMedianDeltaMs: median(differences),
}));
JS
```
