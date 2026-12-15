import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { runCommand } from "./git.ts";

const target = "https://github.com/swarm-ax/swarmready.git";
const ref = `refs/swarmready/retro-verify/${randomUUID()}`;
const directory = mkdtempSync(path.join(os.tmpdir(), "swarmready-retro-"));
const worktree = path.join(directory, "merge");
let added = false;
let failed = false;

function run(command: string, args: string[], cwd = process.cwd()) {
  return runCommand(command, args, cwd);
}
function requireSuccess(command: string, args: string[], fix: string, cwd?: string) {
  const result = run(command, args, cwd);
  if (result.status !== 0) throw new Error(fix);
  return result.stdout.trim();
}

try {
  const head = requireSuccess(
    "git",
    ["rev-parse", "--verify", "HEAD^{commit}"],
    "Commit the PR changes and retry pnpm retro:verify.",
  );
  requireSuccess(
    "git",
    ["fetch", "--no-tags", target, `+refs/heads/main:${ref}`],
    `Fetch ${target} main and retry pnpm retro:verify.`,
  );
  requireSuccess(
    "git",
    ["worktree", "add", "--detach", worktree, ref],
    "Fix the Git worktree error and retry pnpm retro:verify.",
  );
  added = true;
  const merge = run(
    "git",
    [
      "-c",
      "user.name=Swarmready verification",
      "-c",
      "user.email=verify@localhost",
      "merge",
      "--no-commit",
      "--no-ff",
      head,
    ],
    worktree,
  );
  if (merge.status !== 0)
    throw new Error(`Merge conflict; run git fetch ${target} main && git rebase FETCH_HEAD.`);
  const tree = requireSuccess(
    "git",
    ["write-tree"],
    "Resolve the merge and retry pnpm retro:verify.",
    worktree,
  );
  const commit = requireSuccess(
    "git",
    [
      "-c",
      "user.name=Swarmready verification",
      "-c",
      "user.email=verify@localhost",
      "commit-tree",
      tree,
      "-p",
      ref,
      "-p",
      head,
      "-m",
      "Temporary validation merge",
    ],
    "Fix the Git commit error and retry pnpm retro:verify.",
    worktree,
  );
  requireSuccess(
    "git",
    ["reset", "--hard", commit],
    "Fix the Git checkout error and retry pnpm retro:verify.",
    worktree,
  );
  requireSuccess(
    "pnpm",
    ["install", "--frozen-lockfile"],
    "Fix dependency installation with pnpm install --frozen-lockfile and retry pnpm retro:verify.",
    worktree,
  );
  const fragments = run(
    process.execPath,
    ["tools/release-fragments.ts", "--base", "HEAD^1"],
    worktree,
  );
  if (fragments.status !== 0) {
    const detail = fragments.stderr
      .trim()
      .split("\n")
      .find((line) => line.includes("swarmready-check(release-fragments):"));
    throw new Error(
      detail ??
        "Fix the release fragments with pnpm changes:add <bump> <section> <summary> and retry pnpm retro:verify.",
    );
  }
  for (const step of ["format:check", "check", "lint", "test", "test:pack"]) {
    requireSuccess("pnpm", [step], `Fix pnpm ${step} and retry pnpm retro:verify.`, worktree);
  }
} catch (error) {
  failed = true;
  console.error(
    `retro-verify: ${error instanceof Error ? error.message : "Retry pnpm retro:verify."}`,
  );
} finally {
  if (added && run("git", ["worktree", "remove", "--force", worktree]).status !== 0) {
    failed = true;
    console.error(
      `retro-verify: Remove the temporary worktree with git worktree remove --force ${worktree}.`,
    );
  } else {
    rmSync(directory, { recursive: true, force: true });
  }
  if (run("git", ["update-ref", "-d", ref]).status !== 0) {
    failed = true;
    console.error(`retro-verify: Remove the temporary ref with git update-ref -d ${ref}.`);
  }
}
if (failed) process.exitCode = 1;
