import { createHash } from "node:crypto";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { atomicWrite, readOptional } from "./files.ts";
import { ToolError } from "./output.ts";

export function fingerprint(request: string | Uint8Array): string {
  return createHash("sha256").update(request).digest("hex");
}

interface Receipt {
  fingerprint: string;
  data: unknown;
}

function pathFor(dir: string, key: string): string {
  return join(dir, fingerprint(key) + ".json");
}

export function readReceipt(dir: string, key: string, expected: string): Receipt | undefined {
  const value = readOptional(pathFor(dir, key));
  if (value === undefined) return undefined;
  const receipt = JSON.parse(value) as Receipt;
  if (receipt.fingerprint !== expected)
    throw new ToolError(
      "IDEMPOTENCY_CONFLICT",
      "Different request for key " + key + ".",
      "Retry with a new --idempotency-key.",
    );
  return receipt;
}

export function writeReceipt(dir: string, key: string, receipt: Receipt): Receipt {
  const path = pathFor(dir, key);
  while (!atomicWrite(path, JSON.stringify(receipt), "create")) {
    const winner = readReceipt(dir, key, receipt.fingerprint);
    if (winner !== undefined) return winner;
  }
  return receipt;
}

// Run under the maintenance lock. Producers only create immutable entries.
export function sweepReceipts(dir: string, now = Date.now()): number {
  let count = 0;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  for (const name of entries) {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
    const path = join(dir, name);
    if (statSync(path).mtimeMs <= now - 7 * 86400000) {
      unlinkSync(path);
      count++;
    }
  }
  return count;
}
