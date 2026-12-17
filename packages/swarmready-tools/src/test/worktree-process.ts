import { gitProgram, requireProgram, resolveProgram } from "../worktree/git-program.ts";
import {
  inspectGit as readGit,
  inspectGithub as readGithub,
  inspectRemote as readRemote,
} from "../worktree/git.ts";

export { default as childProcess, execFileSync, spawn } from "node:child_process";
export type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

export function inspectGit(cwd: string, args: string[], ceiling?: string): Buffer {
  return readGit(requireProgram(gitProgram()), cwd, args, ceiling);
}

export function inspectRemote(cwd: string, args: string[], timeout: number): Promise<Buffer> {
  return readRemote(requireProgram(gitProgram()), cwd, args, timeout);
}

export function inspectGithub(args: string[], timeout: number): Promise<string> {
  return readGithub(requireProgram(resolveProgram("gh")), args, timeout);
}
