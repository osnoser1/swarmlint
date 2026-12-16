import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, rmSync } from "node:fs";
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

// A handle acts only on the receipt carrying its reservation ID. After
// complete() or abandon(), abandon() is a no-op and plan() or complete()
// throw EVIDENCE_USAGE.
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
  lock: <T>(work: () => T) => Promise<T>;
  // Called under the lock for a pending receipt whose owner died. Return
  // { data } if its planned effects were applied, or nothing after undoing them.
  // Without it, the receipt stays and the call fails with EVIDENCE_RECOVERY_REQUIRED.
  recover?: (effects: unknown) => { data: unknown } | undefined;
}

type Receipt =
  | (ReceiptRequest & {
      state: "pending";
      reservation: string;
      owner: Owner;
      effects?: unknown;
      record: Record<string, unknown>;
    })
  | (ReceiptRequest & { state: "completed"; completedAt: string; data?: unknown });

function parse(path: string): Receipt | undefined {
  // lstat tells a receipt that vanished from an entry that can never be one.
  // Reading a symlink would follow it, and reading a FIFO would block.
  let record: Record<string, unknown> | undefined;
  try {
    if (!lstatSync(path).isFile()) throw unreadableRecord(path, path + " is not a regular file.");
    record = readRecord(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    if (code === "EACCES" || code === "EPERM")
      throw unreadableRecord(path, "Cannot read " + path + ".");
    throw error;
  }
  if (record === undefined) return undefined;
  const { state, command, fingerprint: hash, completedAt, reservation, effects } = record;
  // Any owner or timestamp present must be valid, whatever the state, so a
  // damaged receipt is reported and kept instead of swept.
  const owner = parseOwner(record.owner);
  if (
    typeof command === "string" &&
    typeof hash === "string" &&
    (record.owner === undefined || owner !== undefined) &&
    (completedAt === undefined || isTimestamp(completedAt))
  ) {
    if (state === "pending" && owner !== undefined && typeof reservation === "string")
      return { state, command, fingerprint: hash, reservation, owner, effects, record };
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

// Caller code can run inside JSON.stringify (toJSON, getters, proxies). Every
// write below serializes first and checks the receipt afterwards, so that code
// cannot change ownership between the check and the write.
function handle(
  path: string,
  key: string,
  reservation: string,
  pending: (effects?: unknown) => string,
  completed: (data: unknown) => string,
): Reservation {
  let closed: string | undefined;
  let busy = false;
  const usage = (action: string) =>
    busy
      ? new ToolError(
          "EVIDENCE_USAGE",
          "Cannot " + action + " key " + key + " while another call on its reservation runs.",
          "Call plan, complete and abandon one at a time, never from the data's toJSON.",
        )
      : new ToolError(
          "EVIDENCE_USAGE",
          "Cannot " + action + " key " + key + " after its reservation was " + closed + ".",
          "Call reserveReceipt again to start a new reservation.",
        );
  // Others replace a pending receipt only after its owner died, so the ID
  // still names this reservation until the following write.
  const ours = () => {
    const current = parse(path);
    return current?.state === "pending" && current.reservation === reservation;
  };
  const write = (action: string, serialize: () => string, after?: string) => {
    if (busy || closed !== undefined) throw usage(action);
    busy = true;
    try {
      const text = serialize();
      if (!ours()) {
        closed = "taken over";
        throw new ToolError(
          "EVIDENCE_IN_PROGRESS",
          "Another process took over key " + key + " from this reservation.",
          "Stop applying effects for this key, then retry the same command.",
        );
      }
      atomicWrite(path, text);
      if (after !== undefined) closed = after;
    } finally {
      busy = false;
    }
  };
  return {
    replay: false,
    plan: (effects) => {
      write("plan", () => pending(effects));
    },
    complete: (data) => {
      write("complete", () => completed(data), "completed");
    },
    abandon: () => {
      if (busy) throw usage("abandon");
      if (closed !== undefined) return;
      closed = "abandoned";
      let mine = false;
      try {
        mine = ours();
      } catch (error) {
        // Leave an unreadable receipt for maintenance to report.
        if (!(error instanceof ToolError)) throw error;
      }
      if (mine) rmSync(path, { force: true });
    },
  };
}

const attempts = 5;

// Reserve a key with a pending receipt created no-clobber. A completed receipt
// replays; a live owner's pending receipt yields EVIDENCE_IN_PROGRESS.
export async function reserveReceipt(
  dir: string,
  key: string,
  request: ReceiptRequest,
  options: ReserveOptions,
): Promise<Reserved> {
  // Copy what the caller passed; later changes to those objects must not
  // alter what this reservation compares or writes.
  const { command, fingerprint: hash } = request;
  const { lock, recover } = options;
  if (typeof command !== "string" || typeof hash !== "string")
    throw new ToolError(
      "EVIDENCE_USAGE",
      "A receipt request needs a string command and fingerprint.",
      "Pass { command, fingerprint } with string values.",
    );
  const expected = { command, fingerprint: hash };
  const path = join(dir, fingerprint(key) + ".json");
  const owner = currentOwner();
  const reservation = randomUUID();
  const pending = (effects?: unknown) =>
    JSON.stringify({ version: 1, state: "pending", ...expected, reservation, owner, effects });
  const completed = (data: unknown) =>
    JSON.stringify({
      version: 1,
      state: "completed",
      ...expected,
      completedAt: new Date().toISOString(),
      data,
    });
  // Each pass either reserves, replays, fails or sees another process change
  // the receipt. Stop after a few changes instead of looping forever.
  for (let attempt = 1; ; attempt++) {
    if (attempt > attempts)
      throw new ToolError(
        "EVIDENCE_IN_PROGRESS",
        "The receipt of key " + key + " changed " + attempts + " times while reserving it.",
        "Retry the same command.",
      );
    if (atomicWrite(path, pending(), "create"))
      return handle(path, key, reservation, pending, completed);
    const receipt = inspect(path, key, expected);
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
    const replay = await lock(() => {
      // Only lock holders remove another owner's receipt, so it stays put here.
      const current = inspect(path, key, expected);
      if (current?.state !== "pending" || ownerAlive(current.owner)) return undefined;
      const outcome = recover(current.effects);
      // Keep fields that a newer writer may have added to the record.
      const text =
        outcome === undefined
          ? undefined
          : JSON.stringify({
              ...current.record,
              state: "completed",
              completedAt: new Date().toISOString(),
              data: outcome.data,
            });
      // recover and toJSON ran caller code; act only on the receipt recovered.
      const again = inspect(path, key, expected);
      if (again?.state !== "pending" || again.reservation !== current.reservation)
        throw new ToolError(
          "EVIDENCE_USAGE",
          "The recover callback changed the receipt of key " + key + ".",
          "Undo or confirm the effects in recover without touching the receipt.",
        );
      if (text === undefined) {
        rmSync(path, { force: true });
        return undefined;
      }
      atomicWrite(path, text);
      // Replay what was persisted, as later retries will.
      return { data: (JSON.parse(text) as { data?: unknown }).data };
    });
    if (replay !== undefined) return { replay: true, data: replay.data };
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
