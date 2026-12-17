export interface EvidenceManifestV2 {
  version: 2;
  runId: string;
  originHostId: string;
  repo: string;
  producer: string;
  class: "durable";
  createdAt: string;
  actor: ActorMetadata;
  source: {
    worktree: string | null;
    branch: string | null;
    headSha: string | null;
    initialChangeRequest: string | null;
  };
  retention: { policy: "default"; maxBytesOverride: number | null };
  sensitivityOverride: { approved: boolean; reason: string | null };
  dedupMode: "hardlink" | "copy-fallback";
  summary: { fileCount: number; logicalBytes: number };
  files: Array<
    {
      path: string;
      bytes: number;
      sha256: string;
      sourcePath: string | null;
    } & ({ kind: "file" } | { kind: "link"; target: string })
  >;
  extensions: Record<string, unknown>;
}
export interface ActorMetadata {
  agentRunId?: string | undefined;
  sessionId?: string | undefined;
  harness?: string | undefined;
  role?: string | undefined;
}
export interface DurableRunOptions {
  worktree?: string;
  repo?: string;
  producer: string;
  actor?: ActorMetadata;
  changeRequest?: string;
  pr?: number;
  idempotencyKey?: string;
  maxBytes?: number;
  pin?: { ref: string; reason: string; days?: number | null };
  commitOnError?: boolean;
  extensions?: Record<string, unknown>;
  signal?: AbortSignal;
}

/** A context-free refusal. The writer renders nextAction from the alternative. */
export interface SensitivityRefusal {
  ok: false;
  version: 1;
  file: string;
  ruleId: string;
  alternative: string;
}
export type Inspection = void | { ok: true } | SensitivityRefusal;

export interface SensitivityPolicy {
  inspectPath(relpath: string): Inspection;
  inspector(relpath: string): { update(chunk: Uint8Array): Inspection; finish(): Inspection };
}

export interface StoreConfig {
  root?: string | null;
  defaultHost?: string;
  /** Environment variables read in order when the caller omits an actor field. */
  actorEnv?: { agentRunId?: string[]; sessionId?: string[] };
  policy: SensitivityPolicy;
  verifyOnReuse?: boolean;
  quotas?: { diskHeadroomBytes?: number | null; maxRunBytes?: number; maxRunCeilingBytes?: number };
  /**
   * Fold pending markers when a write probes more than this many (default 256),
   * examining at most this many records per queue.
   */
  pendingMarkerThreshold?: number;
}

export interface PinRecord {
  version: 1;
  pinId: string;
  runIds: string[];
  ref: string;
  reason: string;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export interface EvidenceWarning {
  code: string;
  message: string;
}
export interface CommittedRun {
  runId: string;
  directory: string;
  manifest: EvidenceManifestV2;
  warnings: EvidenceWarning[];
}
export type PutOptions = DurableRunOptions & {
  base?: string;
  approveSensitive?: boolean;
  approvalReason?: string;
};
export type Producer<T> = (session: {
  dir: string;
  addExtension: (k: string, v: unknown) => void;
}) => Promise<T>;

export interface RepoEvidenceStore {
  readonly repo: string;
  withDurableRun<T>(
    options: DurableRunOptions,
    produce: Producer<T>,
  ): Promise<CommittedRun & { result: T }>;
  putFiles(options: PutOptions, paths: string[]): Promise<CommittedRun>;
}

export interface EvidenceStore {
  /** Bind a repo by canonical key, `owner/repo` shorthand, or a checkout. */
  openRepo(selector: string | { worktree: string }): RepoEvidenceStore;
}
