import { join } from "node:path";

import { readOptional, readRecord, ToolError } from "../shared/index.ts";
import type { EvidenceManifestV2 } from "./types.ts";

export const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

export function invalidRecord(path: string): never {
  throw new ToolError(
    "EVIDENCE_IO",
    "Invalid or unsupported evidence record " + path + ".",
    "swarmready evidence reconcile --apply",
  );
}

// Keep shared reader diagnostics inside the evidence error vocabulary.
export function record(path: string): Record<string, unknown> | undefined {
  try {
    return readRecord(path);
  } catch {
    invalidRecord(path);
  }
}

export function manifestFor(base: string, id: string): EvidenceManifestV2 | undefined {
  const path = join(base, "runs", id, "manifest.json");
  let data: EvidenceManifestV2 | null;
  try {
    const text = readOptional(path, undefined, MAX_MANIFEST_BYTES);
    if (text === undefined) return undefined;
    data = JSON.parse(text) as EvidenceManifestV2 | null;
  } catch {
    invalidRecord(path);
  }
  if (data?.version !== 2) invalidRecord(path);
  if (
    data.runId !== id ||
    typeof data.producer !== "string" ||
    typeof data.repo !== "string" ||
    !Array.isArray(data.files)
  )
    invalidRecord(path);
  return data;
}
