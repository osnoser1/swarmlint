import { basename, dirname, join } from "node:path";

import { readOptional, readRecord, shellQuote, ToolError } from "../shared/index.ts";
import type { EvidenceManifestV2 } from "./types.ts";

export const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

export function invalidRecord(path: string, base?: string): never {
  throw new ToolError(
    "EVIDENCE_IO",
    "Invalid or unsupported evidence record " + path + ".",
    base !== undefined && dirname(path) === join(base, "pins")
      ? "Inspect the pin, then move it aside: mv " +
          shellQuote(path) +
          " " +
          shellQuote(join(base, basename(path) + ".invalid"))
      : "swarmready evidence reconcile --apply",
  );
}

// Keep shared reader diagnostics inside the evidence error vocabulary.
export function record(path: string, base?: string): Record<string, unknown> | undefined {
  try {
    return readRecord(path);
  } catch (error) {
    if (base !== undefined && !(error instanceof ToolError && error.code === "UNSUPPORTED_RECORD"))
      invalidRecord(path, base);
    if (error instanceof ToolError)
      throw new ToolError("EVIDENCE_IO", error.message, error.nextAction);
    invalidRecord(path);
  }
}

export class InvalidManifest extends ToolError {}
export function manifestFor(base: string, id: string): EvidenceManifestV2 | undefined {
  const path = join(base, "runs", id, "manifest.json");
  function malformed(): never {
    throw new InvalidManifest(
      "EVIDENCE_IO",
      "Invalid manifest " + path + ".",
      "Restore a verified copy or capture a new run.",
    );
  }
  let data: EvidenceManifestV2 | null;
  const text = readOptional(
    path,
    (_problem, cause) => {
      if (cause !== undefined) invalidRecord(path);
      return malformed();
    },
    MAX_MANIFEST_BYTES,
  );
  try {
    if (text === undefined) return undefined;
    data = JSON.parse(text) as EvidenceManifestV2 | null;
  } catch {
    malformed();
  }
  if (data?.version !== 2) malformed();
  if (
    data.runId !== id ||
    typeof data.producer !== "string" ||
    typeof data.repo !== "string" ||
    !Array.isArray(data.files)
  )
    malformed();
  return data;
}
