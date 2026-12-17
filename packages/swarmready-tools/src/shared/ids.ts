import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { readOptional, writeRecord } from "./files.ts";
import { shellQuote, ToolError } from "./output.ts";

// A host ID is 32 hex digits; the reader and writer share this limit.
const hostIdBytes = 64;

export function hostId(root: string): string {
  const path = join(root, "host-id");
  const invalid = (problem: string) =>
    new ToolError(
      "INVALID_HOST_ID",
      problem,
      "Move it aside to create a new host identity: mv " +
        shellQuote(path) +
        " " +
        shellQuote(path + ".invalid"),
    );
  let id = readOptional(path, invalid, hostIdBytes);
  if (id === undefined) {
    const candidate = randomBytes(16).toString("hex");
    if (writeRecord(path, candidate, "create", hostIdBytes)) return candidate;
    id = readOptional(path, invalid, hostIdBytes);
  }
  if (id === undefined || !/^[a-f0-9]{32}$/u.test(id))
    throw invalid(path + " does not hold 32 lowercase hex digits.");
  return id;
}

export function uuidv7(now = Date.now()): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(now, 0, 6);
  bytes[6] = 0x70 | (bytes.readUInt8(6) & 0x0f);
  bytes[8] = 0x80 | (bytes.readUInt8(8) & 0x3f);
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export function pinId(host: string, now = Date.now()): string {
  return uuidv7(now) + "-" + host.slice(0, 8);
}

export function runId(host: string, now = Date.now()): string {
  const stamp = new Date(now).toISOString().slice(0, 19).replace(/[-:]/gu, "");
  return stamp + "Z-" + pinId(host, now);
}
