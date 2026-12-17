import {
  gitProgram,
  requireProgram,
  resolveProgram,
  withGitSelection,
  type ResolvedProgram,
} from "../worktree/git-program.ts";
import {
  inspectGit as readGit,
  inspectGithub as readGithub,
  inspectRemote as readRemote,
} from "../worktree/git.ts";

export { default as childProcess, execFileSync, spawn } from "node:child_process";
export type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

export async function inspectGit(cwd: string, args: string[], ceiling?: string): Promise<Buffer> {
  return readGit(requireProgram(await testGit()), cwd, args, ceiling);
}

export async function inspectRemote(cwd: string, args: string[], timeout: number): Promise<Buffer> {
  return readRemote(requireProgram(await testGit()), cwd, args, timeout);
}

export async function inspectGithub(args: string[], timeout: number): Promise<string> {
  return readGithub(requireProgram(await resolveProgram("gh")), args, timeout);
}

export { gitProgram as pickGit, resolveProgram as pickProgram } from "../worktree/git-program.ts";

export async function testGit(): Promise<ResolvedProgram | undefined> {
  return withGitSelection(gitProgram);
}
