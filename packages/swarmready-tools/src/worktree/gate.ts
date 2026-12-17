import type { Forge } from "./forge.ts";
import type { inspectGit } from "./git.ts";
import type { Registration } from "./registrations.ts";

export interface Options {
  forge?: Forge;
  trustedRemotes?: Map<string, string>;
  lookupTimeoutMs?: number;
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
  check(context: Context): Failure | undefined;
  batch?(contexts: Context[]): Map<Context, Failure>;
}
export interface Failure {
  reason: string;
  next: string;
}
