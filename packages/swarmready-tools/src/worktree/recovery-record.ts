import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import type { IgnoredEntrySummary, PrunedDisposableSummary } from "./gate.ts";
import {
  defaultJournalDir,
  ensureRepoJournalDirectory,
  hashPathBytes,
  pathBytesToHex,
  type CheckoutPins,
} from "./journal.ts";
import { closeOnExec, type DirectoryCheckOptions } from "./lock-dir.ts";
import { hasUserinfo } from "./remote-url.ts";

// O10: 16 MiB cap on serialized compact recovery record (checked BEFORE any write).
export const maxRecoveryRecordBytes = 16 * 1024 * 1024;

export interface RecoveryRecordPointers {
  readonly gitFile: string;
  readonly adminGitdir: string;
  readonly adminCommondir: string;
}

export interface RecoveryRecordSparseConfig {
  readonly enabled: boolean;
  readonly patterns?: readonly string[];
  readonly skipWorktree: readonly string[];
}

export interface RecoveryRecordSummaries {
  readonly step3At?: number;
  readonly releasedAt: number;
  readonly step5At?: number;
  readonly sealedAt: number;
  readonly containerInspection?: "skipped-by-config";
}

export interface CompactRecoveryRecord {
  readonly schema: 1;
  readonly generation?: string;
  readonly attemptId: string;
  readonly commonHex: string;
  readonly canonicalTargetHex: string;
  readonly rawTargetHex: string;
  readonly canonicalAdminHex: string;
  readonly pins: CheckoutPins;
  readonly pointers: RecoveryRecordPointers;
  readonly branch: string | null;
  // F11: O(1) tracked manifest referencing HEAD tree in $common/objects.
  readonly headOid: string;
  readonly sparseConfig: RecoveryRecordSparseConfig;
  // Non-pruned inspected ignored entries: [relPath, kind, size, class, proofRef?].
  // Zero file contents and zero .env values (WL-copied-ignored-config).
  readonly ignoredEntries: readonly (readonly [string, string, number, string, string?])[];
  // Pruned disposableTree() prefixes: [prefix, rule, dev, ino].
  readonly prunedDisposable: readonly (readonly [string, string, string, string])[];
  readonly checkSummaries: RecoveryRecordSummaries;
}

export interface BuildRecoveryRecordInput {
  readonly generation?: string;
  readonly attemptId: string;
  readonly commonBytes: Buffer;
  readonly canonicalTargetBytes: Buffer;
  readonly rawTargetBytes: Buffer;
  readonly canonicalAdminBytes: Buffer;
  readonly pins: CheckoutPins;
  readonly pointers: RecoveryRecordPointers;
  readonly branch: string | null;
  readonly headOid: string;
  readonly sparseConfig: RecoveryRecordSparseConfig;
  readonly ignoredEntries: readonly IgnoredEntrySummary[];
  readonly prunedDisposable: readonly PrunedDisposableSummary[];
  readonly checkSummaries: RecoveryRecordSummaries;
  readonly maxBytes?: number;
}

export type BuildRecoveryRecordResult =
  | { readonly ok: true; readonly record: CompactRecoveryRecord; readonly serialized: string }
  | { readonly ok: false; readonly reason: "inspection-incomplete"; readonly detail: string };

function sanitizePointer(value: string): string {
  return hasUserinfo(value) ? "<redacted>" : value;
}

// Step 6.4: build compact recovery record containing zero file contents, zero
// .env values, and zero userinfo, enforcing the 16 MiB cap before any write (O10).
export function buildRecoveryRecord(input: BuildRecoveryRecordInput): BuildRecoveryRecordResult {
  const maxBytes = input.maxBytes ?? maxRecoveryRecordBytes;
  const record: CompactRecoveryRecord = {
    schema: 1,
    ...(input.generation === undefined ? {} : { generation: input.generation }),
    attemptId: input.attemptId,
    commonHex: pathBytesToHex(input.commonBytes),
    canonicalTargetHex: pathBytesToHex(input.canonicalTargetBytes),
    rawTargetHex: pathBytesToHex(input.rawTargetBytes),
    canonicalAdminHex: pathBytesToHex(input.canonicalAdminBytes),
    pins: input.pins,
    pointers: {
      gitFile: sanitizePointer(input.pointers.gitFile),
      adminGitdir: sanitizePointer(input.pointers.adminGitdir),
      adminCommondir: sanitizePointer(input.pointers.adminCommondir),
    },
    branch: input.branch,
    headOid: input.headOid,
    sparseConfig: {
      enabled: input.sparseConfig.enabled,
      ...(input.sparseConfig.patterns === undefined
        ? {}
        : { patterns: [...input.sparseConfig.patterns] }),
      skipWorktree: [...input.sparseConfig.skipWorktree],
    },
    ignoredEntries: input.ignoredEntries.map((item) =>
      item.proofRef === undefined
        ? ([item.path, item.kind, item.size, item.classification] as const)
        : ([
            item.path,
            item.kind,
            item.size,
            item.classification,
            sanitizePointer(item.proofRef),
          ] as const),
    ),
    prunedDisposable: input.prunedDisposable.map(
      (item) => [item.prefix, item.rule, item.dev, item.ino] as const,
    ),
    checkSummaries: input.checkSummaries,
  };
  const serialized = JSON.stringify(record) + "\n";
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    return {
      ok: false,
      reason: "inspection-incomplete",
      detail: "ignored-manifest-too-large",
    };
  }
  return { ok: true, record, serialized };
}

export type PersistRecoveryRecordResult =
  | { readonly ok: true; readonly path: string; readonly record: CompactRecoveryRecord }
  | {
      readonly ok: false;
      readonly reason: "inspection-incomplete";
      readonly detail: string;
      readonly next: string;
    }
  | {
      readonly ok: false;
      readonly reason: "record-failed";
      readonly detail: string;
      readonly next: string;
      readonly batchHalted: true;
    };

export function persistRecoveryRecord(
  input: BuildRecoveryRecordInput,
  options: {
    readonly target: string;
    readonly admin: string;
    readonly journalDir?: string;
    readonly journalDirCheck?: DirectoryCheckOptions;
    readonly retryCommand: string;
    readonly recoveryCommand: string;
  },
): PersistRecoveryRecordResult {
  const built = buildRecoveryRecord(input);
  if (!built.ok) {
    return {
      ok: false,
      reason: "inspection-incomplete",
      detail: built.detail,
      next: options.retryCommand,
    };
  }
  const journalBase = options.journalDir ?? defaultJournalDir();
  if (journalBase === undefined) {
    return {
      ok: false,
      reason: "record-failed",
      detail: "journal directory unavailable",
      next: options.recoveryCommand,
      batchHalted: true,
    };
  }
  const repoDir = ensureRepoJournalDirectory(journalBase, input.commonBytes, {
    ...options.journalDirCheck,
    excluded: [...(options.journalDirCheck?.excluded ?? []), options.target, options.admin],
  });
  if (!repoDir.ok) {
    return {
      ok: false,
      reason: "record-failed",
      detail: repoDir.detail,
      next: options.recoveryCommand,
      batchHalted: true,
    };
  }
  const targetHash = hashPathBytes(input.canonicalTargetBytes);
  const finalPath = join(
    repoDir.canonical,
    "recovery-" + targetHash + "-" + input.attemptId + ".json",
  );
  const tempPath = join(
    repoDir.canonical,
    ".tmp-recovery-" + process.pid + "-" + randomUUID() + ".json",
  );
  let fd: number | undefined;
  try {
    fd = openSync(
      tempPath,
      constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        constants.O_NOFOLLOW |
        closeOnExec,
      0o600,
    );
    writeFileSync(fd, built.serialized, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tempPath, finalPath);
    const dirFd = openSync(
      repoDir.canonical,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | closeOnExec,
    );
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
    return { ok: true, path: finalPath, record: built.record };
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore temp cleanup error.
    }
    return {
      ok: false,
      reason: "record-failed",
      detail: error instanceof Error ? error.message : String(error),
      next: options.recoveryCommand,
      batchHalted: true,
    };
  }
}
