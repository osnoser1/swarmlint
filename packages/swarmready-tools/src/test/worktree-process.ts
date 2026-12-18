import {
  gitProgram,
  gitSelectionActive,
  programPath,
  requireProgram,
  resolveProgram,
  withGitSelection,
  type GitProgram,
} from "../worktree/git-program.ts";
import {
  inspectGit as readGit,
  inspectGithub as readGithub,
  inspectRemote as readRemote,
} from "../worktree/git.ts";

export { default as childProcess, execFileSync, spawn } from "node:child_process";
export type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

export function inspectGit(cwd: string, args: string[], ceiling?: string): Promise<Buffer> {
  return withTestGit((git) => readGit(requireProgram(git), cwd, args, ceiling));
}

export function inspectRemote(cwd: string, args: string[], timeout: number): Promise<Buffer> {
  return withTestGit((git) => readRemote(requireProgram(git), cwd, args, timeout));
}

export async function inspectGithub(args: string[], timeout: number): Promise<string> {
  return readGithub(requireProgram(await resolveProgram("gh")), args, timeout);
}

export { gitProgram as pickGit, resolveProgram as pickProgram } from "../worktree/git-program.ts";

// A Git handle is valid only inside its pass. Launch inside the callback: it
// joins the running pass, confirmed or not, or starts one when none is running.
export async function withTestGit<T>(
  run: (git: GitProgram | undefined) => T | Promise<T>,
): Promise<T> {
  if (gitSelectionActive()) return run(gitProgram());
  return withGitSelection(() => run(gitProgram()));
}

export function testGitPath(): Promise<string | undefined> {
  return withTestGit((git) => (git === undefined ? undefined : programPath(git)));
}
