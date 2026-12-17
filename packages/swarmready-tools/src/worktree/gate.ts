import type { inspectGit } from "./git.ts";
import type { Registration } from "./registrations.ts";

export interface Options {
  ownership?: string;
  now?: () => number;
  releasedAt?: number;
  processes?: () => string[] | import("./observation.ts").View;
  repo: string;
  cwd: string;
  defaultBranch?: string;
  refs: string[];
  patterns: string[];
}
export interface Context {
  admin?: string;
  ownership: import("./ownership.ts").Ownership;
  processes: ReturnType<typeof import("./observation.ts").processObservation>;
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
