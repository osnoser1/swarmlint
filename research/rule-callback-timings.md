# Rule callback timings

Catalog entries that cite a per-rule callback time link this page. Each figure is the median of seven one-thread runs of `oxlint --debug timings` over this repository, after one discarded warm-up run. The run uses the repository's own `.oxlintrc.json` with every linked rule set to `"error"` everywhere, the Oxlint version pinned in `package.json`, and the Node version pinned in `devEngines`.

Callback time is what Oxlint attributes to the rule. It excludes process startup, parsing, and type resolution, so it is not a wall-time delta. Oxlint 1.97.0 prints no row for some native rules, such as `eslint/max-classes-per-file` and `typescript/no-explicit-any`; their entries keep only the aggregate comparison.

## Results

Measured on commit `0b98715` with this change's presets, Oxlint 1.97.0, and Node 26.15.0 over 135 files. An earlier run of the same procedure under Node 24.17.0 gave medians up to 42% higher, so compare figures only within one Node version.

| Rule                                     | Median callback time | Range (7 runs) | Calls |
| ---------------------------------------- | -------------------: | -------------- | ----: |
| `swarmready/descriptor-lock-identity`    |              2.46 ms | 2.11–3.28 ms   | 1,145 |
| `swarmready/no-inode-only-identity`      |             11.06 ms | 7.93–14.95 ms  | 9,639 |
| `swarmready/no-policy-suppression`       |              1.08 ms | 0.96–1.23 ms   |   270 |
| `swarmready/no-relative-package-imports` |             35.10 ms | 32.68–39.09 ms | 8,211 |
| `swarmready/no-signal-zero-liveness`     |              1.89 ms | 1.79–2.50 ms   | 7,516 |
| `swarmready/require-suppression-reason`  |              0.95 ms | 0.91–1.30 ms   |   270 |

## Reproduce

Run from the repository root after `pnpm install --frozen-lockfile` and `pnpm build`. The catalog supplies the rule list: every entry that links this page is measured, so adding a figure needs no change to a shared list. Set `RUNS` to change the number of measured runs.

```sh
out_dir=$(mktemp -d)
git grep -l 'research/rule-callback-timings.md' -- 'rules/**/*.md' |
  while IFS= read -r rule_file; do sed -n '2s/^id: //p' "$rule_file"; done |
  sort > "$out_dir/rules.txt"

pnpm exec node --input-type=module - "$out_dir" "${RUNS:-7}" <<'JS'
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const [outDir, runs] = [process.argv[2], Number(process.argv[3])];
const rules = readFileSync(`${outDir}/rules.txt`, "utf8").trim().split("\n");
const config = JSON.parse(readFileSync(".oxlintrc.json", "utf8"));
config.rules = { ...config.rules };
for (const id of rules) config.rules[id] = "error";
config.overrides = (config.overrides ?? []).map((override) => ({
  ...override,
  rules: Object.fromEntries(
    Object.entries(override.rules ?? {}).filter(([id]) => !rules.includes(id)),
  ),
}));
// A unique name lets concurrent runs share the root, where relative paths resolve.
const overlay = `.rule-callback-timings-${randomUUID()}.json`;
writeFileSync(overlay, JSON.stringify(config));

const oxlint = "node_modules/.bin/oxlint";
const samples = Object.fromEntries(rules.map((id) => [id, []]));
const calls = {};
let files;
try {
  for (let run = 0; run <= runs; run++) {
    const lint = spawnSync(
      oxlint,
      ["--threads", "1", "--debug", "timings", "-f", "default", "-c", overlay, "."],
      { encoding: "utf8" },
    );
    assert.ok(lint.status === 0 || lint.status === 1, lint.stderr);
    const text = `${lint.stdout}\n${lint.stderr}`;
    writeFileSync(`${outDir}/run-${run}.txt`, text);
    files = Number(/on (\d+) files/u.exec(text)?.[1]);
    if (run === 0) continue;
    for (const id of rules) {
      const row = text.split("\n").find((line) => line.split(/\s+/u)[0] === id);
      assert.ok(row, `${id} has no timing row; remove the link from its entry.`);
      const [, ms, , count] = row.trim().split(/\s+/u);
      samples[id].push(Number(ms));
      calls[id] = Number(count);
    }
  }
} finally {
  rmSync(overlay, { force: true });
}

const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const result = {
  oxlint: spawnSync(oxlint, ["--version"], { encoding: "utf8" }).stdout.trim(),
  node: process.version,
  files,
  runs,
  rules: rules.map((id) => ({
    id,
    medianMs: median(samples[id]),
    minMs: Math.min(...samples[id]),
    maxMs: Math.max(...samples[id]),
    calls: calls[id],
  })),
};
writeFileSync(`${outDir}/result.json`, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
JS
```
