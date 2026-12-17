import type { Forge } from "./forge.ts";
import type { inspectGit, inspectRemote } from "./git.ts";
import type { Registration } from "./registrations.ts";

export interface Options {
  ownership?: string;
  processAllowlist?: string[];
  now?: () => number;
  forge?: Forge;
  remoteLookup?: typeof inspectRemote;
  trustedRemotes?: Map<string, string>;
  lookupTimeoutMs?: number;
  releasedAt?: number;
  processes?: () => string[] | import("./observation.ts").View;
  repo: string;
  cwd: string;
  defaultBranch?: string;
  refs: string[];
  patterns: string[];
  minIdleHours?: number;
  walkBudgetMs?: number;
  monotonic?: () => number;
}
export interface Context {
  admin?: string;
  treeConfig?: import("./tree-config.ts").TreeConfig;
  ownership: import("./ownership.ts").Ownership;
  processes: ReturnType<typeof import("./observation.ts").processObservation>;
  entry: Registration;
  options: Options;
  common: string;
  git: typeof inspectGit;
  target: string | undefined;
  sharedTarget: boolean;
  registeredPaths: string[];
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
