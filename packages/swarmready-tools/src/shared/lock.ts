import { mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { atomicWrite, readRecord } from "./files.ts";
import { shellQuote, ToolError } from "./output.ts";
import { currentOwner, ownerAlive, parseOwner, type Owner } from "./process.ts";

interface Database {
  exec(sql: string): void;
  close(): void;
}

async function sqlite(path: string): Promise<Database> {
  try {
    // Only Bun reaches this branch; native builds run the node:sqlite path.
    if (process.versions.bun !== undefined) {
      const require = createRequire(import.meta.url);
      return new (require("bun:sqlite") as { Database: new (path: string) => Database }).Database(
        path,
      );
    }
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path);
    // Closures keep the receiver, which a native method reference loses.
    return { exec: (sql: string) => db.exec(sql), close: () => db.close() };
  } catch (error) {
    if (
      ["ERR_UNKNOWN_BUILTIN_MODULE", "MODULE_NOT_FOUND"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw new ToolError(
        "SQLITE_UNAVAILABLE",
        "This runtime has neither node:sqlite nor bun:sqlite.",
        "Install Node.js 22.17 or later, then rerun the command.",
      );
    throw error;
  }
}

// The owner record only explains contention. SQLite alone decides who holds
// the lock, so a stale record from a crashed holder never blocks anyone.
function ownerRecord(path: string): string {
  return path + ".owner.json";
}

function liveOwner(path: string): Owner | undefined {
  try {
    const owner = parseOwner(readRecord(ownerRecord(path)));
    return owner !== undefined && ownerAlive(owner) ? owner : undefined;
  } catch {
    return undefined;
  }
}

function busy(path: string): ToolError {
  const owner = liveOwner(path);
  return owner === undefined
    ? new ToolError(
        "LOCK_BUSY",
        "Maintenance lock " + path + " is held by an unknown process.",
        "Find the holder with lsof " + shellQuote(path) + ", then retry after it exits.",
      )
    : new ToolError(
        "LOCK_BUSY",
        "Maintenance lock " +
          path +
          " is held by PID " +
          owner.pid +
          " since " +
          owner.startedAt +
          ".",
        "Retry after PID " + owner.pid + " exits; check it with ps -p " + owner.pid + ".",
      );
}

// BEGIN IMMEDIATE takes the SQLite write lock, which the OS releases when the
// holder dies. Waiting polls so other async work keeps running.
export async function withMaintenanceLock<T>(
  path: string,
  work: () => T | Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  const wait = options.waitMs ?? 5000;
  if (!Number.isFinite(wait) || wait < 0) throw new RangeError("Use a finite, nonnegative waitMs.");
  const deadline = performance.now() + wait;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = await sqlite(path);
  try {
    db.exec("PRAGMA busy_timeout=0");
    for (;;) {
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        const failure = error as { errcode?: number; code?: string };
        if (failure.errcode !== 5 && failure.code !== "SQLITE_BUSY") throw error;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw busy(path);
      await delay(Math.min(25, remaining));
    }
    const record = ownerRecord(path);
    try {
      atomicWrite(record, JSON.stringify({ version: 1, ...currentOwner() }));
      return await work();
    } finally {
      rmSync(record, { force: true });
      db.exec("ROLLBACK");
    }
  } finally {
    db.close();
  }
}
