import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  signalCommandGroup,
  spawnManagedCommand as spawn,
  spawnManagedCommandSync as spawnSync,
} from "./git.ts";

const target = "https://github.com/swarm-ax/swarmready.git";
const namespace = "refs/swarmready/retro-verify/";
const ref = `${namespace}${randomUUID()}`;
const directory = mkdtempSync(path.join(os.tmpdir(), "swarmready-retro-"));
const worktree = path.join(directory, "merge");
const gitEnv = { ...process.env };
// Resolve this list in the caller's environment, as hooks and rebase set these variables.
const localVars = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" });
if (localVars.status !== 0) throw new Error("Cannot list Git environment variables.");
for (const name of localVars.stdout.trim().split("\n")) delete gitEnv[name];
const rootResult = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
const root = rootResult.stdout.trim();
let added = false;
let interrupted: keyof typeof signals | undefined;
let child: ReturnType<typeof spawn> | undefined;
const signals = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
for (const signal of Object.keys(signals) as (keyof typeof signals)[]) {
  process.on(signal, () => {
    interrupted ??= signal;
    if (child?.pid !== undefined) {
      try {
        if (process.platform === "win32") child.kill(signal);
        else signalCommandGroup(child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
  });
}

type Result = { status: number | null; stdout: string; stderr: string };
async function run(command: string, args: string[], cwd = root): Promise<Result> {
  if (interrupted) throw new Error(`Interrupted by ${interrupted}.`);
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd,
      env: gitEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    child = proc;
    let stdout = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8").on("data", (data: string) => (stdout += data));
    proc.stderr.setEncoding("utf8").on("data", (data: string) => (stderr += data));
    proc.on("error", reject);
    proc.on("close", (status) => {
      child = undefined;
      if (interrupted) reject(new Error(`Interrupted by ${interrupted}.`));
      else resolve({ status, stdout, stderr });
    });
  });
}
function git(args: string[], cwd = root) {
  return run("git", ["-C", cwd, ...args]);
}
// Keep the failing lines, not the whole log: one line must stay readable.
const failing = /(✖|not ok|error|fail|conflict|fatal)/iu;
function detail(result: Result) {
  const lines = `${result.stdout}\n${result.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const picked = lines.filter((line) => failing.test(line));
  const text = (picked.length > 0 ? picked : lines).slice(-20).join(" | ");
  return text.length > 2000 ? `…${text.slice(-2000)}` : text;
}
async function requireSuccess(result: Promise<Result>, fix: string) {
  const value = await result;
  if (value.status !== 0) throw new Error(`${fix}${detail(value) ? ` ${detail(value)}` : ""}`);
  return value.stdout.trim();
}
let failure = "";
try {
  if (rootResult.status !== 0) throw new Error("Run pnpm retro:verify from a Git worktree.");
  // Concurrent runs never touch each other's worktrees or refs. Only drop
  // registrations whose directory is already gone (for example after SIGKILL).
  await git(["worktree", "prune"]);
  const head = await requireSuccess(
    git(["rev-parse", "--verify", "HEAD^{commit}"]),
    "Commit the PR changes and retry pnpm retro:verify.",
  );
  await requireSuccess(
    git(["fetch", "--no-tags", target, `+refs/heads/main:${ref}`]),
    `Fetch ${target} main and retry pnpm retro:verify.`,
  );
  const base = await requireSuccess(git(["rev-parse", ref]), "Resolve the target and retry.");
  if (head !== base) {
    await requireSuccess(
      git(["worktree", "add", "--detach", worktree, ref]),
      "Fix the Git worktree error and retry pnpm retro:verify.",
    );
    added = true;
    const merge = await git(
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
    if (merge.status !== 0) {
      const conflicts = await git(["diff", "--name-only", "--diff-filter=U"], worktree);
      const remedy = conflicts.stdout.trim()
        ? `Merge conflict; run git fetch ${target} main && git rebase FETCH_HEAD.`
        : `Test merge failed; if this is a shallow clone, run git fetch --unshallow, then retry pnpm retro:verify.`;
      throw new Error(`${remedy} ${detail(merge)}`);
    }
    const tree = await requireSuccess(
      git(["write-tree"], worktree),
      "Write the test merge tree and retry.",
    );
    const commit = await requireSuccess(
      git(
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
        worktree,
      ),
      "Create the test merge commit and retry.",
    );
    await requireSuccess(
      git(["reset", "--hard", commit], worktree),
      "Check out the test merge and retry.",
    );
    const recipe = `Test merge with target failed; reproduce with dir=$(mktemp -d) && git fetch ${target} main && git worktree add --detach "$dir" FETCH_HEAD && git -C "$dir" merge --no-ff ${head} && cd "$dir" && pnpm install --frozen-lockfile && (remove it afterwards with git worktree remove --force "$dir"), then run`;
    await requireSuccess(
      run("pnpm", ["install", "--frozen-lockfile"], worktree),
      `${recipe} pnpm install --frozen-lockfile.`,
    );
    const fragments = await run(
      process.execPath,
      ["tools/release-fragments.ts", "--base", "HEAD^1"],
      worktree,
    );
    if (fragments.status !== 0)
      throw new Error(
        `${recipe} node tools/release-fragments.ts --base HEAD^1. ${detail(fragments)}`,
      );
    for (const step of ["format:check", "check", "lint", "test", "test:pack"]) {
      await requireSuccess(run("pnpm", [step], worktree), `${recipe} pnpm ${step}.`);
    }
  } else {
    console.log(
      "retro-verify: HEAD equals the target; nothing to verify. Create a commit and retry.",
    );
  }
} catch (error) {
  failure = error instanceof Error ? error.message : "Retry pnpm retro:verify.";
} finally {
  // Cleanup must run even after a signal; do not let run() reject it.
  const cleanup = (args: string[]) =>
    spawnSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  const registered =
    root !== "" &&
    cleanup(["worktree", "list", "--porcelain", "-z"])
      .stdout.split("\0")
      .includes(`worktree ${worktree}`);
  if (added || registered || existsSync(path.join(worktree, ".git"))) {
    if (cleanup(["worktree", "remove", "--force", worktree]).status !== 0)
      failure += ` Remove the temporary worktree with git worktree remove --force ${worktree}.`;
  }
  if (!existsSync(worktree)) rmSync(directory, { recursive: true, force: true });
  if (root !== "" && cleanup(["update-ref", "-d", ref]).status !== 0)
    failure += ` Remove the temporary ref with git update-ref -d ${ref}.`;
}
if (interrupted)
  failure = `Interrupted by ${interrupted}.${failure.includes(" Remove the temporary") ? failure.slice(failure.indexOf(" Remove the temporary")) : ""}`;
if (failure) console.error(`retro-verify: ${failure.replace(/\s+/g, " ").trim()}`);
if (interrupted) process.exitCode = signals[interrupted];
else if (failure) process.exitCode = 1;
