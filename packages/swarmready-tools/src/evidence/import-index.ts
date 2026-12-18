import { join } from "node:path";

import { isTimestamp, writeRecord } from "../shared/index.ts";
import { subdir } from "./layout.ts";
import { usage } from "./links.ts";
import { SHA } from "./payload.ts";
import { directory, live } from "./query.ts";
import { invalidRecord, record } from "./records.ts";
import { RUN_ID } from "./reservation.ts";
import type { EvidenceManifestV2, ImportStatus } from "./types.ts";

/**
 * The durable record of one imported source: `import/<sourceDigest>.json`.
 * Publication creates it, prune adds `prunedAt`, and nothing deletes it while
 * the repo exists, so an import never repeats once its run is gone.
 */
export interface ImportRecord {
  version: number;
  runId: string;
  createdAt: string;
  importedAt: string;
  prunedAt?: string;
}

export function importPath(base: string, digest: string): string {
  return join(base, "import", digest + ".json");
}

export function readImport(base: string, digest: string): ImportRecord | undefined {
  if (!SHA.test(digest) || directory(base, "import") === undefined) return undefined;
  const path = importPath(base, digest);
  const data = record(path);
  if (!data) return undefined;
  const { version, runId, createdAt, importedAt, prunedAt } = data;
  if (
    version !== 1 ||
    typeof runId !== "string" ||
    !RUN_ID.test(runId) ||
    !isTimestamp(createdAt) ||
    !isTimestamp(importedAt) ||
    (prunedAt !== undefined && !isTimestamp(prunedAt))
  )
    invalidRecord(path);
  return prunedAt === undefined
    ? { version, runId, createdAt, importedAt }
    : { version, runId, createdAt, importedAt, prunedAt };
}

/** Create the record for an imported run. An existing record is never replaced. */
export function recordImport(base: string, m: EvidenceManifestV2): void {
  const digest = m.import?.sourceDigest;
  const importedAt = m.import?.importedAt;
  if (digest === undefined || importedAt === undefined || !SHA.test(digest)) return;
  const value = { version: 1, runId: m.runId, createdAt: m.createdAt, importedAt };
  writeRecord(join(subdir(base, "import"), digest + ".json"), JSON.stringify(value), "create");
}

export function needsImport(base: string, m: EvidenceManifestV2): boolean {
  const digest = m.import?.sourceDigest;
  return digest !== undefined && SHA.test(digest) && readImport(base, digest) === undefined;
}

/** Add `prunedAt` once the record's run has left the store. Repeats are no-ops. */
export function markPruned(base: string, digest: string, runId: string, prunedAt: string): boolean {
  const current = readImport(base, digest);
  if (current === undefined || current.runId !== runId || current.prunedAt !== undefined)
    return false;
  const { version, createdAt, importedAt } = current;
  const value = { version, runId, createdAt, importedAt, prunedAt };
  writeRecord(importPath(base, digest), JSON.stringify(value));
  return true;
}

/** Where a source digest stands, from its record and its run directory only. */
export function importStatus(base: string, digest: string): ImportStatus {
  const found = readImport(base, digest);
  if (found === undefined) return { digest, runId: null, present: false };
  const present = live(base, found.runId);
  return present || found.prunedAt === undefined
    ? { digest, runId: found.runId, present }
    : { digest, runId: found.runId, present, prunedAt: found.prunedAt };
}

export function findImports(base: string, digests: readonly unknown[]): ImportStatus[] {
  if (!Array.isArray(digests) || !digests.length)
    usage("Supply at least one source digest.", "Pass one or more lowercase hex SHA-256 digests.");
  const unique = new Set<string>();
  for (const digest of digests) {
    if (typeof digest !== "string" || !SHA.test(digest))
      usage(
        "Invalid source digest " + JSON.stringify(digest) + ".",
        "Pass each source digest as a lowercase hex SHA-256.",
      );
    unique.add(digest);
  }
  return [...unique].map((digest) => importStatus(base, digest));
}
