import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { repositoryRoot } from "./git.ts";

const root = repositoryRoot();
const oxlint = fileURLToPath(new URL("../node_modules/oxlint/bin/oxlint", import.meta.url));
const checks = globSync("tools/lint-checks/*.ts", { cwd: root }).sort();

run([oxlint, "--deny-warnings", "--format=agent", "."]);
for (const check of checks) run([check]);

function run(args: string[]): void {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
