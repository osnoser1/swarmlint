import type { ProofPolicy } from "./export-proof.ts";
import type { Forge } from "./forge.ts";
import type { GitProgram } from "./git-program.ts";
import type { GitInspection, RemoteLookup } from "./git.ts";
import type { Candidate, Lookup } from "./identity-batch.ts";
import type { IgnoredPolicy } from "./ignored-policy.ts";
import type { Registration } from "./registrations.ts";

export interface TreeStat {
  readonly isDir: boolean;
  readonly uid: number;
  readonly mode: number;
  readonly mtimeMs: number;
}

export interface ProcessMountSnapshotter {
  scanBatchWithSnapshot(
    candidates: readonly {
      readonly target: string | undefined;
      readonly admin?: string | undefined;
    }[],
    allowlist?: string[],
  ): Promise<{
    readonly view: import("./observation.ts").View;
    readonly observedAt: number;
    readonly mountTable: import("./mounts.ts").Table | undefined;
  }>;
}

export interface Options {
  ignored?: IgnoredPolicy;
  proof?: ProofPolicy;
  ownership?: string;
  processAllowlist?: string[];
  now?: () => number;
  forge?: Forge;
  remoteLookup?: RemoteLookup;
  trustedRemotes?: Map<string, string>;
  lookupTimeoutMs?: number;
  identityLookup?: Lookup;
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
  stallWitness?: import("./platform.ts").StallWitnessProvider;
  journalDir?: string;
  lockDir?: string;
  recoveryCommand?: string;
  journalDirCheck?: import("./lock-dir.ts").DirectoryCheckOptions;
  admissionProbe?: (
    keys: readonly import("./platform.ts").AdmissionKey[],
  ) => Promise<import("./admission.ts").AdmissionProbeResult>;
  journalLstat?: (
    paths: readonly Buffer[],
  ) => Promise<readonly import("./git.ts").PathStatResult[]>;
  // Step 3 / 5 retire eligibility options (B4, F3, F4, F15).
  automatic?: boolean;
  autoRetireEnabled?: boolean;
  optOutLabels?: readonly string[];
  singlePathRetry?: (context: Context) => string;
  mountTable?: import("./mounts.ts").Table;
  processMount?: ProcessMountSnapshotter;
  treeLstat?: (path: string) => TreeStat;
  excludedSubtrees?: ReadonlyMap<string, readonly string[]>;
  deadlineMs?: number;
  containersConfig?: "default" | "none";
}
export interface EvidenceFileSummary {
  readonly relPath: string;
  readonly size: number;
  readonly sha256?: string;
  readonly proofRef?: string;
}
export interface IgnoredEntrySummary {
  readonly path: string;
  readonly kind: string;
  readonly size: number;
  readonly classification: string;
  readonly proofRef?: string;
}
export interface PrunedDisposableSummary {
  readonly prefix: string;
  readonly rule: string;
  readonly dev: string;
  readonly ino: string;
}
export interface Context {
  admin?: string;
  treeConfig?: import("./tree-config.ts").TreeConfig;
  ownership: import("./ownership.ts").Ownership;
  processes: ReturnType<typeof import("./observation.ts").processObservation>;
  entry: Registration;
  options: Options;
  common: string;
  git: GitInspection;
  program: GitProgram | undefined;
  target: string | undefined;
  sharedTarget: boolean;
  candidate: Candidate | undefined;
  identityNext: string;
  registeredPaths: string[];
  gitRepo: string;
  retry: string;
  processScanAllowsSecondary?: boolean;
  forgeObservation?: {
    readonly observedAt: number;
    readonly expiresAt: number;
    readonly maxAgeMs: number;
  };
  processScanObservedAt?: number;
  mountTable?: import("./mounts.ts").Table;
  containerInspection?: "skipped-by-config";
  evidenceFiles?: EvidenceFileSummary[];
  ignoredEntries?: IgnoredEntrySummary[];
  prunedDisposable?: PrunedDisposableSummary[];
  sparseSkipWorktree?: string[];
}
export interface Gate {
  order: number;
  reasons: string[];
  check(context: Context, pass: Pass): Failure | undefined | Promise<Failure | undefined>;
}
export interface Pass {
  storage?: Map<string, Promise<string>>;
  verified?: Promise<Map<Context, string>>;
  candidates: Context[];
  remoteResults?: Promise<Map<Context, Failure>>;
}
export interface Failure {
  reason: string;
  next: string;
}
