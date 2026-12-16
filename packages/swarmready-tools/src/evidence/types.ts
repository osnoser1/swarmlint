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

export type Inspection = void | { ok: true } | { ok: false; ruleId: string; nextAction: string };

export interface SensitivityPolicy {
  /** Return or throw a refusal with nextAction on a restricted path or byte sequence. */
  inspectPath(relpath: string): Inspection;
  inspector(relpath: string): { update(chunk: Uint8Array): Inspection; finish(): Inspection };
}

export interface StoreConfig {
  root?: string | null;
  defaultHost?: string;
  actorEnv?: { agentRunId?: string; sessionId?: string };
  policy: SensitivityPolicy;
  verifyOnReuse?: boolean;
  quotas?: { diskHeadroomBytes?: number | null; maxRunBytes?: number; maxRunCeilingBytes?: number };
}

export interface CommittedRun {
  runId: string;
  directory: string;
  manifest: EvidenceManifestV2;
}
export type PutOptions = DurableRunOptions & {
  baseDir?: string;
  approveSensitive?: boolean;
  approvalReason?: string;
};
export type Producer<T> = (session: {
  dir: string;
  addExtension: (k: string, v: unknown) => void;
}) => Promise<T>;

export interface EvidenceStore {
  withDurableRun<T>(
    options: DurableRunOptions,
    produce: Producer<T>,
  ): Promise<CommittedRun & { result: T }>;
  putFiles(options: PutOptions, paths: string[]): Promise<CommittedRun>;
  diagnostics: { invalid_blob_repairs_total: number; agent_evidence_emlink_fallback_total: number };
}
