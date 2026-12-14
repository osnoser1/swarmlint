# Repeat the guardrail research

1. Run the protocol monthly, after an oxlint or tsrs minor release, or when a consumer reports a new failure class. Record the date, previous run date, tool versions, target repo and full target commit, and the swarmready catalog commit. Set the brief placeholders to those values. Use `none` for the previous run date on the first run.
2. Choose a private `{{OUT_DIR}}` outside all checkouts. The default is `~/research/swarmready/<YYYY-MM-DD>/`. Put the consumer paths in a private text file such as `~/.config/swarmready/research-repos.txt`, with one path per line and optional lines starting with `#`. Relative paths are resolved from the list file's directory. Give the list path to the consumer survey only.
3. Use the **agent-orchestration** skill to delegate three tracks in parallel. Apply the **deep-research** skill's researcher instructions to each track. Run the three [web briefs](briefs/) together for catalog changes, agent evidence, and boundary tooling. Run the [target audit](briefs/repo-audit.md) on one pinned repo, and the [consumer survey](briefs/consumer-survey.md) on the private list.
4. After all tracks finish, use the [report brief](briefs/report-writer.md) to synthesize the notes. Cite public facts with the final source URL, publication or access date, and version when relevant. Cite local evidence with a pinned commit, repo-relative path or issue reference, exact command, and measured count or time. Keep private identities and raw evidence in the private output directory.
5. Run the [catalog gap brief](briefs/catalog-gap.md) against the recorded catalog commit. Apply the [scope test](../README.md#what-belongs-here) before proposing shared changes. Commit only anonymized catalog changes through normal PRs. Before committing, check the staged diff with `git diff --cached | grep -ci -f ~/.config/agent-orchestration/private-terms.txt` and verify that it prints `0`. Run `pnpm check` and validate the PR body with `node tools/check.ts --pr-body <file>`.

## Brief placeholders

Set these from the run record before dispatching the briefs:

- `{{DATE}}`: current research date.
- `{{PREVIOUS_RUN_DATE}}`: date of the previous run, or `none` for the first run.
- `{{PREVIOUS_OUT_DIR}}`: private directory containing the previous run's notes, or `none` for the first run.
- `{{OUT_DIR}}`: private output directory for this run.
- `{{TARGET_REPO}}`: local path of the target repository.
- `{{TARGET_COMMIT}}`: full pinned target commit SHA.
- `{{CATALOG_COMMIT}}`: pinned swarmready catalog commit SHA.
- `{{OXLINT_VERSION}}`: Oxlint version being researched.
- `{{CONSUMERS_FILE}}`: private file listing consumer repository paths.

## Run the tools

Run from the swarmready checkout. Put input files and outputs in the private directory. When you omit `--out`, measure and inventory write JSON to stdout and a summary table to stderr. With `--out`, they create a new JSON file and print the table to stdout. Gap writes Markdown. Set `--out` to a new file outside the swarmready checkout.

```sh
pnpm --silent research:measure --repo "$TARGET_REPO" --commit "$TARGET_COMMIT" \
  --config "$BASE_CONFIG" --candidates "$OUT_DIR/candidates.txt" --timings \
  --out "$OUT_DIR/measure.json"

pnpm --silent research:inventory --repos "$CONSUMERS_FILE" --out "$OUT_DIR/inventory.json"

pnpm --silent research:gap --catalog-commit "$CATALOG_COMMIT" \
  --findings "$OUT_DIR/inventory.json" --findings "$OUT_DIR/measure.json" \
  --out "$OUT_DIR/gap.md"
```

- **Measure.** The directory containing `--config` is the install and analysis directory. Pass an existing repo-relative path to a JSON, JSONC, JavaScript, or TypeScript base config. Oxlint loads the base config when measuring rules. The tool uses a detached worktree owned by a temporary clone and removes the scratch directory on completion or failure. Supply one rule ID per line, optionally followed by a JSON options object. Each run keeps the base config and adds one explicit rule at error severity. A failed candidate gets an entry in the JSON and Markdown reports. Other candidates continue, and the command exits unsuccessfully after writing partial results. With `--no-install`, the tool invokes executables directly from `PATH` without running pnpm in the worktree. Make the required executables and plugins available before the run. The JSON records the Node, Oxlint, and tsrs versions and uses `null` for an unavailable linter or compiler outside the requested mode. Use `--timings` for timing output if the pinned Oxlint version emits it. Use repositories you trust, since installation, script configs, and lint plugins can execute code.
- **Function metrics.** Use `--per-function` with a candidate list of `eslint/complexity`, `eslint/max-statements`, `eslint/max-lines-per-function`, `eslint/max-depth`, or `eslint/max-params`. The tool preserves the candidate options and sets `max: 1`. The results include the actual measured value and source location for every diagnostic. Values at or below one produce no diagnostic. `max-depth` reports individual blocks, so use location and measured depth when applying thresholds.
- **Compiler flags.** Supply `--tsconfig-flags <file>` alone or with `--candidates`. Each line holds a compiler option without leading dashes, optionally followed by a JSON boolean, number, or string. A bare option means `true`. In a flags-only run, `--config` supplies the working directory and the tool leaves the file unread. The tool measures a baseline and runs the tsrs API with `noEmit` for each flag. It reports each error count and the difference from the baseline. A failed flag is reported alongside the successful runs.
- **Inventory.** The tool reads the locally cached `origin/HEAD` and its target without changing checkouts. Update the remote-tracking refs before the run if you need fresh evidence. If the default branch is missing, run `git remote set-head origin --auto` in that consumer first. Inventory records per-repository errors alongside successful repositories. Inventory parses JavaScript and TypeScript configs without executing them. It reports explicit rule declarations with each override’s file globs, literal rule names in tracked JS plugins, source suppression comments, and compiler options as written. It maps the Oxlint root option `options.reportUnusedDisableDirectives` to the corresponding catalog rule. Configs under `fixtures` or `__fixtures__` still appear in the inventory. Both JSON and Markdown list the paths excluded from the enabled-rule aggregate. Review dynamic configs, inherited presets, rules enabled by categories or defaults, computed plugin exports, and untracked package plugins manually before treating a rule as absent.
- **Gap.** Pass any combination of measurement and inventory JSON with repeated `--findings`. Candidate runs show measured counts. The consumer comparison uses explicitly enabled inventory rules and implemented `adopt` lint catalog entries. Planned entries are listed independently. The gap brief adds scope, evidence, and rollout judgment.
