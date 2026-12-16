import {
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  type BigIntStats,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { ToolError } from "./output.ts";

interface Database {
  exec(sql: string): void;
  close(): void;
}

async function sqlite(path: string): Promise<Database | undefined> {
  const require = createRequire(import.meta.url);
  try {
    if (process.versions.bun !== undefined)
      return new (require("bun:sqlite") as { Database: new (path: string) => Database }).Database(
        path,
      );
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path);
    return { exec: (sql: string) => db.exec(sql), close: () => db.close() };
  } catch (error) {
    if (
      ["ERR_UNKNOWN_BUILTIN_MODULE", "MODULE_NOT_FOUND"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      return undefined;
    throw error;
  }
}

function removeOwner(dir: string, name: string, identity: BigIntStats): void {
  const file = join(dir, name);
  const current = statSync(file, { bigint: true, throwIfNoEntry: false });
  if (current?.ino !== identity.ino || current.dev !== identity.dev) return;
  unlinkSync(file);
  // A contender may already have replaced the empty directory.
  try {
    rmdirSync(dir);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  }
}

function recover(dir: string): void {
  try {
    const [name] = readdirSync(dir);
    if (name === undefined || !/^\d+-[A-Za-z0-9]+$/u.test(name)) return;
    const fd = openSync(join(dir, name), "r");
    try {
      const identity = fstatSync(fd, { bigint: true });
      try {
        process.kill(Number.parseInt(name, 10), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") removeOwner(dir, name, identity);
        else if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      }
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Publish a nonempty directory atomically. A stale reaper can only unlink the
// unique owner name it observed, even if another contender wins after stat.
function tryFile(dir: string): (() => void) | undefined {
  const temp = mkdtempSync(dir + ".");
  const name = process.pid + "-" + basename(temp).slice(-6);
  let published = false;
  try {
    const fd = openSync(join(temp, name), "wx", 0o600);
    try {
      const identity = fstatSync(fd, { bigint: true });
      try {
        renameSync(temp, dir);
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? ""))
          throw error;
        recover(dir);
        return undefined;
      }
      published = true;
      return () => removeOwner(dir, name, identity);
    } finally {
      closeSync(fd);
    }
  } finally {
    if (!published) rmSync(temp, { recursive: true, force: true });
  }
}

export async function withMaintenanceLock<T>(
  path: string,
  work: () => T | Promise<T>,
  options: { waitMs?: number; backend?: "sqlite" | "file" } = {},
): Promise<T> {
  const wait = options.waitMs ?? 5000;
  if (!Number.isFinite(wait) || wait < 0) throw new RangeError("Use a finite, nonnegative waitMs.");
  const deadline = performance.now() + wait;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = options.backend === "file" ? undefined : await sqlite(path);
  if (options.backend === "sqlite" && db === undefined)
    throw new ToolError(
      "SQLITE_UNAVAILABLE",
      "SQLite unavailable.",
      "Use Node.js with node:sqlite enabled.",
    );

  try {
    db?.exec("PRAGMA busy_timeout=0");
    for (;;) {
      let ready = true;
      try {
        db?.exec("BEGIN IMMEDIATE");
      } catch (error) {
        const failure = error as { errcode?: number; code?: string };
        if (failure.errcode !== 5 && failure.code !== "SQLITE_BUSY") throw error;
        ready = false;
      }
      if (ready) {
        // Share the file gate with processes whose runtime lacks SQLite.
        const release = tryFile(path + ".lock");
        if (release !== undefined) {
          try {
            return await work();
          } finally {
            release();
          }
        }
        db?.exec("ROLLBACK");
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0)
        throw new ToolError(
          "LOCK_BUSY",
          "Maintenance lock busy at " + path + ".",
          "Retry after maintenance finishes.",
        );
      await delay(Math.min(25, remaining));
    }
  } finally {
    db?.close();
  }
}
