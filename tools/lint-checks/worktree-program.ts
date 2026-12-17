import { fileURLToPath } from "node:url";

import { repositoryRoot, runCommand } from "../git.ts";

const test = "packages/swarmready-tools/src/worktree/git-program.types.test.ts";
const tsrs = fileURLToPath(new URL("../../node_modules/tsrs/bin/tsrs", import.meta.url));
const result = runCommand(
  process.execPath,
  [
    tsrs,
    "--ignoreConfig",
    "--noEmit",
    "--strict",
    "--skipLibCheck",
    "--target",
    "ESNext",
    "--module",
    "NodeNext",
    "--allowImportingTsExtensions",
    "--types",
    "node",
    test,
  ],
  repositoryRoot(),
);
if (result.status !== 0) {
  for (const problem of (result.stdout + result.stderr).trim().split("\n")) {
    console.error(
      `${test}:1: swarmready-lint(worktree-program): ${problem} Use resolver-issued programs for worktree process launches.`,
    );
  }
  process.exitCode = 1;
}
