import { resolve } from "node:path";

import { ToolError } from "../shared/output.ts";
import type { Options } from "../worktree/gate.ts";
import { inventory, contract, checkIndex } from "../worktree/inventory.ts";

export const schema = {
  name: "worktree",
  description:
    "List registered checkouts without changing them. Supply the default branch name and repeat protected full refs or patterns (* spans slashes). Missing policy keeps the checkout. Use --ownership none for a standalone repository or pass a trusted JSON file with repo, requiredSources, maxAgeMs and either file or command (argv with {repo-dir}) plus timeoutMs. The inspection prints this command, so keep credentials out of argv.",
  commands: ["inventory", "contract"],
  flags: [
    "--help",
    "--json",
    "--repo-dir DIR",
    "--ownership none|CONFIG",
    "--min-idle-hours N",
    "--mode advise|auto",
    "--default-branch NAME",
    "--protected-ref REF",
    "--protected-pattern GLOB",
  ],
};
export const codes: ReadonlyMap<string, string> = new Map<string, string>();
function usage(): never {
  throw new ToolError(
    "WORKTREE_USAGE",
    "Invalid worktree command or option.",
    "Run swarmready help worktree.",
  );
}
export function run([command, ...args]: string[], json = true): unknown {
  checkIndex();
  if (command === "contract" && !args.length) return contract();
  if (command !== "inventory") usage();
  const cwd = process.cwd();
  const options: Options = { repo: cwd, cwd, refs: [], patterns: [] };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i],
      value = args[i + 1];
    if (value === undefined || value === "" || value.startsWith("--")) usage();
    if (flag === "--repo-dir") options.repo = resolve(cwd, value);
    else if (flag === "--ownership") {
      if (options.ownership !== undefined) usage();
      options.ownership = value === "none" ? value : resolve(cwd, value);
    } else if (flag === "--default-branch") options.defaultBranch = value;
    else if (flag === "--protected-ref") options.refs.push(value);
    else if (flag === "--protected-pattern") options.patterns.push(value);
    else if (flag === "--mode") {
      if (value !== "advise" && value !== "auto") usage();
    } else if (flag === "--min-idle-hours") {
      if (!/^\d+(?:\.\d+)?$/u.test(value) || !Number.isFinite(Number(value))) usage();
    } else usage();
  }
  const rows = inventory(options);
  if (json) return rows;
  return rows.map((row) =>
    [row.verdict, row.id, row.reason, "ownership=" + row.ownership, row.next].join(" "),
  );
}
