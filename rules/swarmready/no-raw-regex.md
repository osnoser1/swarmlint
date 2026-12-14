---
id: swarmready/no-raw-regex
kind: lint
verdict: adopt
applies-to: [typescript, project-specific]
blocking: true
---

## Agent failure it prevents

An agent ports a compatibility-sensitive pattern directly to JavaScript and changes the behavior expected by downstream consumers.

## Configuration

Configure this rule locally. Its settings depend on the repository.

Load `@swarm-ax/swarmready` in `jsPlugins` and set `"swarmready/no-raw-regex": "error"` in an override for parity-sensitive modules. See [this repository's Oxlint config](../../.oxlintrc.json) for scoped activation. The rule checks regex literals and reads of the global `RegExp` constructor, including dot access, static bracket access, and destructuring from `globalThis`, Node's `global`, `window`, or `self`. Aliases are reported where they acquire the constructor. Set `["error", {"alternative": "compatPattern from './patterns.ts'"}]` to name the project's wrapper in the diagnostic. The default refers to the project's compatibility wrapper.

String literals and templates in the first argument to `match`, `matchAll`, and `search` bypass the wrapper. The check also covers literal separators and search strings in `split`, `replace`, and `replaceAll` to surface native matching choices during a parity port. JavaScript treats those string arguments as literal text. The rule matches method names syntactically and does not resolve receiver types or trace pattern variables.

## Message contract

Point to the pattern or constructor access and name the configured compatibility wrapper. For literal separators and search strings in `split`, `replace`, and `replaceAll`, ask for a named string constant to make literal matching explicit.

## Evidence

[Engine parity guard](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/regex-rule.mjs). [Known gaps](https://github.com/swarm-ax/agent-orchestration/issues/673).

## Cost

The engine parity scan at `cc772276` reported 6 diagnostics across 10 source files after excluding its wrapper. An unscoped inventory reported 81 diagnostics across 35 engine files and 6,026 across 6,605 files in `apps`, `packages`, `scripts`, `evals`, and `oxlint-plugin-t3code` at t3code commit `9742513fc9c9f4f53b87609c45977273a81af4de`. Restricting that run to `apps packages scripts` gives 5,403 diagnostics across 6,514 files. Those counts include ordinary native matching and illustrate the cost of applying the rule outside a parity boundary. Oxlint 1.97.0 recorded 0.594 ms over 493 callbacks in this repository's `oxlint --debug=timings` run.

Run from a detached checkout of that t3code commit with Node 26 and Swarmready's locked Oxlint 1.97.0 installed:

```sh
(
  export SWARMREADY_CHECKOUT=/absolute/path/to/swarmready
  audit_dir=$(mktemp -d)
  trap 'rm -r "$audit_dir"' EXIT
  node --input-type=module - > "$audit_dir/oxlintrc.json" <<'JS'
import { join } from "node:path";
console.log(JSON.stringify({
  jsPlugins: [join(process.env.SWARMREADY_CHECKOUT, "packages/swarmready/src/index.ts")],
  categories: { correctness: "off" },
  options: { respectEslintDisableDirectives: false },
  rules: { "swarmready/no-raw-regex": "error" },
}));
JS
  node "$SWARMREADY_CHECKOUT/node_modules/oxlint/bin/oxlint" \
    --threads=4 --disable-nested-config --config "$audit_dir/oxlintrc.json" --format=json \
    apps packages scripts evals oxlint-plugin-t3code > "$audit_dir/results.json" || test "$?" -eq 1 || exit 1
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const report = JSON.parse(readFileSync(0, "utf8"));
    const count = report.diagnostics.filter(({ code }) => code === "swarmready(no-raw-regex)").length;
    console.log(report.number_of_files, count);
  ' < "$audit_dir/results.json"
)
```

## Exceptions

Keep ordinary native regex outside parity-sensitive paths. Turn the rule off for the exact compatibility wrapper file with a reviewed Oxlint override. Shadowed constructors, type-only references, and direct `instanceof RegExp` checks are allowed.

### Limits

The rule does not resolve receiver types or follow arbitrary computed pattern values. It recognizes wrappers around literals and concatenations that contain an inline string or template at pattern positions. Computed literal-text searches and separators remain allowed.

### Bypass

TypeScript wrappers around global constructors or literal patterns and inline string concatenation in `match`, `matchAll`, or `search` still trigger the check.
