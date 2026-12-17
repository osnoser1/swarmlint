import type { Forge } from "./forge.ts";
import type { inspectGit, inspectRemote } from "./git.ts";
import type { Registration } from "./registrations.ts";

export interface Options {
  forge?: Forge;
  remoteLookup?: typeof inspectRemote;
  trustedRemotes?: Map<string, string>;
  lookupTimeoutMs?: number;
  repo: string;
  cwd: string;
  defaultBranch?: string;
  refs: string[];
  patterns: string[];
}
export interface Context {
  admin?: string;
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
  check(context: Context, pass: Pass): Failure | undefined | Promise<Failure | undefined>;
}
export interface Pass {
  candidates: Context[];
  remoteResults?: Promise<Map<Context, Failure>>;
}
export interface Failure {
  reason: string;
  next: string;
}
