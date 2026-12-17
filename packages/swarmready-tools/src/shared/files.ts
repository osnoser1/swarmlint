import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { shellQuote, ToolError } from "./output.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Records are small. The reader refuses anything larger than this, so every
// record writer checks the same limit first.
export const recordBytes = 1 << 20;

// The one reader for store and runtime records. It returns undefined only
// when nothing is at path. A symlink, FIFO, directory or other non-regular
// entry, an unreadable or oversized file, or bytes that are not UTF-8 throw
// invalid(problem), so callers report the record instead of using it.
export function readOptional(
  path: string,
  invalid: (problem: string, cause?: unknown) => ToolError = (problem, cause) =>
    Object.assign(unreadableRecord(path, problem), { cause }),
  maxBytes = recordBytes,
): string | undefined {
  const irregular = path + " is not a regular file.";
  let fd: number;
  try {
    if (!lstatSync(path).isFile()) throw invalid(irregular);
    // An entry swapped in after lstat is neither followed nor waited on.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error instanceof ToolError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP") throw invalid(irregular, error);
    if (code === "EACCES" || code === "EPERM") throw invalid("Cannot read " + path + ".", error);
    throw error;
  }
  try {
    // Writers replace records by rename, so the descriptor may name a newer
    // file than lstat saw; what matters is that it is a regular file.
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw invalid(irregular);
    if (stat.size > maxBytes) throw invalid(path + " is larger than " + maxBytes + " bytes.");
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    for (;;) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
      if (length > stat.size) throw invalid(path + " grew while it was read.");
    }
    try {
      return utf8.decode(bytes.subarray(0, length));
    } catch {
      throw invalid(path + " is not valid UTF-8.");
    }
  } finally {
    closeSync(fd);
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

// The one writer for store and runtime records. A record the reader would
// refuse is never written, so the previous state stays on disk.
export function writeRecord(
  path: string,
  text: string,
  mode: "replace" | "create" = "replace",
  maxBytes = recordBytes,
): boolean {
  const size = Buffer.byteLength(text);
  if (size > maxBytes)
    throw new ToolError(
      "EVIDENCE_INVALID_INPUT",
      "The record " +
        path +
        " would take " +
        size +
        " bytes, over the " +
        maxBytes +
        "-byte limit.",
      "Pass a smaller payload so the record fits in " +
        maxBytes +
        " bytes; keep large data in files and record their paths.",
    );
  return atomicWrite(path, text, mode);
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
