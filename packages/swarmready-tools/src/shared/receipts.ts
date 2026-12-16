import { createHash } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  atomicWrite,
  isTimestamp,
  readRecord,
  sweepTemporaries,
  unreadableRecord,
} from "./files.ts";
import { ToolError } from "./output.ts";
import { currentOwner, ownerAlive, parseOwner, type Owner } from "./process.ts";

export function fingerprint(request: string | Uint8Array): string {
  return createHash("sha256").update(request).digest("hex");
}

export interface ReceiptRequest {
  command: string;
  fingerprint: string;
}

export interface Reservation {
  replay: false;
  // Persist planned effects, such as a run ID, before applying them.
  plan(effects: unknown): void;
  complete(data: unknown): void;
  abandon(): void;
}

export type Reserved = Reservation | { replay: true; data: unknown };

export interface ReserveOptions {
  // Runs work under the lock that guards recovery and sweeps of this directory.
  lock<T>(work: () => T): Promise<T>;
  // Called under the lock for a pending receipt whose owner died. Return
  // { data } if its planned effects were applied, or nothing after undoing them.
  // Without it, the receipt stays and the call fails with EVIDENCE_RECOVERY_REQUIRED.
  recover?: (effects: unknown) => { data: unknown } | undefined;
}

type Receipt =
  | (ReceiptRequest & { state: "pending"; owner: Owner; effects?: unknown })
  | (ReceiptRequest & { state: "completed"; completedAt: string; data?: unknown });

function parse(path: string): Receipt | undefined {
  const record = readRecord(path);
  if (record === undefined) return undefined;
  const { state, command, fingerprint: hash, completedAt } = record;
  if (typeof command === "string" && typeof hash === "string") {
    const owner = parseOwner(record.owner);
    if (state === "pending" && owner !== undefined)
      return { state, command, fingerprint: hash, owner, effects: record.effects };
    if (state === "completed" && isTimestamp(completedAt))
      return { state, command, fingerprint: hash, completedAt, data: record.data };
  }
  throw unreadableRecord(path);
}

function inspect(path: string, key: string, request: ReceiptRequest): Receipt | undefined {
  const receipt = parse(path);
  if (
    receipt !== undefined &&
    (receipt.command !== request.command || receipt.fingerprint !== request.fingerprint)
  )
    throw new ToolError(
      "EVIDENCE_IDEMPOTENCY_MISMATCH",
      "Key " + key + " already belongs to a different " + receipt.command + " request.",
      "Repeat the original request, or rerun with a new --idempotency-key.",
    );
  return receipt;
}

// Reserve a key with a pending receipt created no-clobber. A completed receipt
// replays; a live owner's pending receipt yields EVIDENCE_IN_PROGRESS.
export async function reserveReceipt(
  dir: string,
  key: string,
  request: ReceiptRequest,
  options: ReserveOptions,
): Promise<Reserved> {
  const path = join(dir, fingerprint(key) + ".json");
  const owner = currentOwner();
  const pending = (effects?: unknown) =>
    JSON.stringify({ version: 1, state: "pending", ...request, owner, effects });
  const completed = (data: unknown) =>
    JSON.stringify({
      version: 1,
      state: "completed",
      ...request,
      completedAt: new Date().toISOString(),
      data,
    });
  for (;;) {
    if (atomicWrite(path, pending(), "create"))
      return {
        replay: false,
        plan: (effects) => {
          atomicWrite(path, pending(effects));
        },
        complete: (data) => {
          atomicWrite(path, completed(data));
        },
        abandon: () => {
          rmSync(path, { force: true });
        },
      };
    const receipt = inspect(path, key, request);
    if (receipt === undefined) continue;
    if (receipt.state === "completed") return { replay: true, data: receipt.data };
    if (ownerAlive(receipt.owner))
      throw new ToolError(
        "EVIDENCE_IN_PROGRESS",
        "Key " +
          key +
          " is reserved by PID " +
          receipt.owner.pid +
          " since " +
          receipt.owner.startedAt +
          ".",
        "Retry after PID " +
          receipt.owner.pid +
          " exits; check it with ps -p " +
          receipt.owner.pid +
          ".",
      );
    // The dead owner may have applied effects; deleting its receipt would repeat them.
    const { recover } = options;
    if (recover === undefined)
      throw new ToolError(
        "EVIDENCE_RECOVERY_REQUIRED",
        "Key " +
          key +
          " was reserved by PID " +
          receipt.owner.pid +
          ", which exited before completing; its effects are unresolved.",
        "Run swarmready evidence reconcile --apply, then retry the same command.",
      );
    const recovered = await options.lock(() => {
      // Only lock holders remove another owner's receipt, so it stays put here.
      const current = inspect(path, key, request);
      if (current?.state !== "pending" || ownerAlive(current.owner)) return undefined;
      const outcome = recover(current.effects);
      if (outcome === undefined) rmSync(path, { force: true });
      else {
        // Keep fields that a newer writer may have added to the record.
        const record = { ...readRecord(path), state: "completed", data: outcome.data };
        atomicWrite(path, JSON.stringify({ ...record, completedAt: new Date().toISOString() }));
      }
      return outcome;
    });
    if (recovered !== undefined) return { replay: true, data: recovered.data };
  }
}

// Run under the reservation lock. Pending receipts stay until recovery
// resolves their effects; unreadable ones are reported, never deleted.
export function sweepReceipts(
  dir: string,
  { now = Date.now(), ttlMs = 7 * 86400000 } = {},
): { removed: number; unreadable: string[] } {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { removed: 0, unreadable: [] };
    throw error;
  }
  sweepTemporaries(dir, now);
  let removed = 0;
  const unreadable: string[] = [];
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
    const path = join(dir, name);
    let receipt: Receipt | undefined;
    try {
      receipt = parse(path);
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      unreadable.push(path);
      continue;
    }
    if (receipt?.state === "completed" && Date.parse(receipt.completedAt) <= now - ttlMs) {
      rmSync(path, { force: true });
      removed++;
    }
  }
  return { removed, unreadable };
}
