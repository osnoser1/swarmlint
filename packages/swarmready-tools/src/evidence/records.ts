import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";

import { ToolError } from "../shared/index.ts";
import type { EvidenceManifestV2 } from "./types.ts";

export const MAX_RECORD_BYTES = 64 * 1024 * 1024;

export function invalidRecord(path: string): never {
  throw new ToolError(
    "EVIDENCE_IO",
    "Invalid or unsupported evidence record " + path + ".",
    "swarmready evidence reconcile --apply",
  );
}

// Bound both the allocation and the read even if a file grows after lstat.
// Keep this check local until the shared record reader enforces the same limits.
export function record(path: string, version = 1): Record<string, unknown> | undefined {
  try {
    const entry = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    if (entry === undefined) return undefined;
    if (!entry.isFile() || entry.size > BigInt(MAX_RECORD_BYTES)) invalidRecord(path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd, { bigint: true });
      if (
        !info.isFile() ||
        info.dev !== entry.dev ||
        info.ino !== entry.ino ||
        info.size !== entry.size
      )
        invalidRecord(path);
      const bytes = Buffer.alloc(Number(info.size) + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (count === 0) break;
        offset += count;
      }
      if (offset !== bytes.length - 1) invalidRecord(path);
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)),
      );
      if (typeof value !== "object" || value === null || Array.isArray(value)) invalidRecord(path);
      const data = value as Record<string, unknown>;
      if (data.version !== version) invalidRecord(path);
      return data;
    } finally {
      closeSync(fd);
    }
  } catch {
    invalidRecord(path);
  }
}

export function manifestFor(base: string, id: string): EvidenceManifestV2 | undefined {
  const path = join(base, "runs", id, "manifest.json");
  const data = record(path, 2);
  if (data === undefined) return undefined;
  if (
    data.runId !== id ||
    typeof data.producer !== "string" ||
    typeof data.repo !== "string" ||
    !Array.isArray(data.files)
  )
    invalidRecord(path);
  return data as unknown as EvidenceManifestV2;
}
