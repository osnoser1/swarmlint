import type { inspectGit } from "./git.ts";
import type { Registration } from "./registrations.ts";

export interface Options {
  repo: string;
  cwd: string;
  defaultBranch?: string;
  refs: string[];
  patterns: string[];
}
export interface Context {
  entry: Registration;
  options: Options;
  common: string;
  git: typeof inspectGit;
  target: string | undefined;
  sharedTarget: boolean;
  gitRepo: string;
  retry: string;
}
export interface Gate {
  order: number;
  reasons: string[];
  check(context: Context): { reason: string; next: string } | undefined;
}
