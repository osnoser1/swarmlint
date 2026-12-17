import type { inspectGit } from "./git.ts";
import type { Registration } from "./registrations.ts";

export interface Options {
  now?: () => number;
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
  check(context: Context): { reason: string; next: string } | undefined;
}
