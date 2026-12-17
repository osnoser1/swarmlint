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

export function inspectGit(cwd: string, args: string[], ceiling?: string): Buffer {
  return readGit(requireProgram(testGit()), cwd, args, ceiling);
}

export function inspectRemote(cwd: string, args: string[], timeout: number): Promise<Buffer> {
  return readRemote(requireProgram(testGit()), cwd, args, timeout);
}

export function inspectGithub(args: string[], timeout: number): Promise<string> {
  return readGithub(requireProgram(resolveProgram("gh")), args, timeout);
}

export { gitProgram as pickGit, resolveProgram as pickProgram } from "../worktree/git-program.ts";

export function testGit(): ResolvedProgram | undefined {
  return withGitSelection(gitProgram);
}
