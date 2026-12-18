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

// RFC 9562 section 6.2 method 1: rand_a and the top 30 bits of rand_b hold a
// 42-bit counter. A new millisecond seeds it randomly with the top bit clear;
// the same or an earlier millisecond reuses the last one and increments it,
// so IDs from one generator never decrease even when the clock goes back.
// On counter overflow the timestamp advances by one millisecond.
const counterBits = 2 ** 42;
const lowBits = 2 ** 30;
const seedBits = 2 ** 41;

export function uuidv7Generator(
  random: (size: number) => Uint8Array = randomBytes,
  state = { lastMs: -1, counter: 0 },
): (now?: number) => string {
  let { lastMs, counter } = state;
  return (now = Date.now()) => {
    const bytes = Buffer.from(random(16));
    if (now > lastMs) {
      lastMs = now;
      counter = bytes.readUIntBE(0, 6) % seedBits;
    } else if (++counter === counterBits) {
      lastMs += 1;
      counter = bytes.readUIntBE(0, 6) % seedBits;
    }
    const high = Math.floor(counter / lowBits);
    const low = counter % lowBits;
    bytes.writeUIntBE(lastMs, 0, 6);
    bytes[6] = 0x70 | (high >>> 8);
    bytes[7] = high & 0xff;
    bytes.writeUInt32BE(0x80 * 2 ** 24 + low, 8);
    const hex = bytes.toString("hex");
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
  };
}

// Monotonic within the process; the embedded time is never below the last ID's.
export const uuidv7: (now?: number) => string = uuidv7Generator();

export function pinId(host: string, now = Date.now()): string {
  return uuidv7(now) + "-" + host.slice(0, 8);
}

export function runId(host: string, now = Date.now()): string {
  const stamp = new Date(now).toISOString().slice(0, 19).replace(/[-:]/gu, "");
  return stamp + "Z-" + pinId(host, now);
}
