import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { shellQuote, ToolError } from "./output.ts";

export function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const temporary = /^\..+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/u;

function linkNew(existing: string, path: string): boolean {
  try {
    linkSync(existing, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

export function atomicWrite(
  path: string,
  data: string | Uint8Array,
  mode: "replace" | "create" = "replace",
): boolean {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, "." + basename(path) + "." + randomUUID() + ".tmp");
  const fd = openSync(temp, "wx", 0o600);
  let created = true;
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (mode === "create") created = linkNew(temp, path);
    else renameSync(temp, path);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Keep the original failure; sweepTemporaries removes the leftover.
    }
    throw error;
  }
  if (mode === "create") rmSync(temp, { force: true });
  if (created) {
    const parent = openSync(dir, "r");
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
  }
  return created;
}

// Remove temp files of writers that crashed. Writers rename theirs within seconds.
export function sweepTemporaries(dir: string, now = Date.now(), maxAgeMs = 3600000): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  let count = 0;
  for (const name of names) {
    if (!temporary.test(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && stat.mtimeMs <= now - maxAgeMs) {
      rmSync(path, { force: true });
      count++;
    }
  }
  return count;
}

// Records store UTC times exactly as Date#toISOString writes them.
export function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

export function unreadableRecord(path: string, problem = "Cannot parse " + path + "."): ToolError {
  return new ToolError(
    "UNREADABLE_RECORD",
    problem,
    "Inspect it, then move it aside: mv " + shellQuote(path) + " " + shellQuote(path + ".invalid"),
  );
}

// Every JSON record carries a version. Readers ignore unknown fields.
export function readRecord(path: string, version = 1): Record<string, unknown> | undefined {
  const text = readOptional(path);
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw unreadableRecord(path);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw unreadableRecord(path);
  const record = value as Record<string, unknown>;
  if (record.version === version) return record;
  if (typeof record.version !== "number" || !Number.isSafeInteger(record.version))
    throw unreadableRecord(path);
  throw new ToolError(
    "UNSUPPORTED_RECORD",
    path + " has record version " + record.version + "; this swarmready reads " + version + ".",
    "Upgrade swarmready: npm install @swarm-ax/swarmready-tools@latest",
  );
}
