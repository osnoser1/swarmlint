import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { isAbsolute, join } from "node:path";

import { hashPathBytes } from "./journal.ts";
import { closeOnExec, currentUid } from "./lock-dir.ts";

export const advisorySchemaVersion = 1 as const;
export const advisoryMaxBytes = 65536;
export const defaultAdvisoryTtlSeconds = 900;
export const advisoryUnavailableNext = "swarmready worktree inventory --json" as const;

const utf8Fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const repoHashPattern = /^[0-9a-f]{64}$/u;
const pathKeyPattern = /^[0-9a-f]{16}$/u;
const rfc3339UtcPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/u;

export interface AdvisoryCacheV1 {
  readonly schema: 1;
  readonly repo: string;
  readonly at: number;
  readonly observed_at: string;
  readonly ttl_seconds: number;
  readonly min_idle_hours: number;
  readonly count: number;
  readonly eligible: readonly string[];
}

export function defaultAdvisoryDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const state = env.XDG_STATE_HOME;
  if (state !== undefined && state !== "" && isAbsolute(state)) return join(state, "swarmready");
  const home = env.HOME;
  if (home !== undefined && home !== "" && isAbsolute(home))
    return join(home, ".local", "state", "swarmready");
  return undefined;
}

// 64-char lowercase hex SHA-256 of raw canonical Git common directory bytes (O19).
export function advisoryRepoId(commonBytes: Buffer): string {
  return hashPathBytes(commonBytes);
}

// 16-char lowercase hex truncated SHA-256 of raw canonical checkout path bytes (O19).
export function advisoryPathKey(canonicalCheckoutBytes: Buffer): string {
  return hashPathBytes(canonicalCheckoutBytes).slice(0, 16);
}

export function advisoryCachePath(stateDir: string, commonBytes: Buffer): string {
  return join(stateDir, "worktree-advisory-" + advisoryRepoId(commonBytes) + ".json");
}

function parseRfc3339UtcMs(value: string): number | undefined {
  const match = rfc3339UtcPattern.exec(value);
  if (match === null) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const frac = match[7] ?? "";
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59)
    return undefined;
  const msPart = frac === "" ? 0 : Number(frac.slice(0, 3).padEnd(3, "0"));
  const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, msPart);
  if (!Number.isFinite(epochMs)) return undefined;
  const check = new Date(epochMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  )
    return undefined;
  return epochMs;
}

function normalizeMinIdleHours(value: number): number {
  if (Object.is(value, -0)) return 0;
  return Math.trunc(value) === value ? Math.trunc(value) : value;
}

function validOwnedDir(stat: BigIntStats, uid: number): boolean {
  return (
    stat.isDirectory() &&
    stat.uid === BigInt(uid) &&
    (stat.mode & 0o077n) === 0n &&
    (stat.mode & 0o700n) === 0o700n
  );
}

function validOwnedFile(stat: BigIntStats, uid: number): boolean {
  return (
    stat.isFile() &&
    stat.nlink === 1n &&
    stat.uid === BigInt(uid) &&
    (stat.mode & 0o7777n) === 0o600n &&
    stat.size >= 0n &&
    stat.size <= BigInt(advisoryMaxBytes)
  );
}

function openVerifiedAdvisoryDir(
  dir: string,
  uid: number,
  createIfMissing: boolean,
): { readonly ok: true; readonly fd: number } | { readonly ok: false; readonly detail: string } {
  if (!isAbsolute(dir) || dir.includes("\0"))
    return { ok: false, detail: "Advisory directory must be an absolute path." };
  const dirFlags =
    constants.O_RDONLY |
    constants.O_DIRECTORY |
    constants.O_NOFOLLOW |
    (process.platform === "linux" ? closeOnExec : 0);
  let fd: number;
  try {
    fd = openSync(dir, dirFlags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" && createIfMissing) {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        fd = openSync(dir, dirFlags);
      } catch (createError) {
        return {
          ok: false,
          detail:
            "Cannot create advisory state directory " +
            dir +
            ": " +
            (createError instanceof Error ? createError.message : String(createError)),
        };
      }
    } else {
      return {
        ok: false,
        detail:
          "Cannot open advisory state directory " +
          dir +
          ": " +
          (error instanceof Error ? error.message : String(error)),
      };
    }
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    const listed = lstatSync(dir, { bigint: true });
    if (
      opened.dev !== listed.dev ||
      opened.ino !== listed.ino ||
      !validOwnedDir(opened, uid) ||
      !validOwnedDir(listed, uid)
    ) {
      closeSync(fd);
      return {
        ok: false,
        detail: "Advisory state directory " + dir + " must be an owned 0700 directory.",
      };
    }
    return { ok: true, fd };
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error on failure path.
    }
    return {
      ok: false,
      detail:
        "Cannot verify advisory state directory " +
        dir +
        ": " +
        (error instanceof Error ? error.message : String(error)),
    };
  }
}

export interface PublishAdvisoryOptions {
  readonly commonBytes: Buffer;
  readonly eligiblePaths: readonly Buffer[];
  readonly minIdleHours: number;
  readonly completeUnfilteredRun: boolean;
  readonly stateDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly nowMs?: number;
  readonly ttlSeconds?: number;
  readonly euid?: () => number | undefined;
}

export type PublishAdvisoryResult =
  | { readonly ok: true; readonly skipped: true }
  | {
      readonly ok: true;
      readonly skipped: false;
      readonly path: string;
      readonly cache: AdvisoryCacheV1;
    }
  | {
      readonly ok: false;
      readonly reason: "advisory-unavailable";
      readonly next: typeof advisoryUnavailableNext;
      readonly detail: string;
    };

// Publish advisory cache schema v1 atomically (0700 dir, 0600 file, <= 64 KiB,
// exclusive temp file + fsync file + rename + fsync dir). Never throws;
// filtered/incomplete runs skip without overwriting existing cache.
export function publishAdvisoryCache(options: PublishAdvisoryOptions): PublishAdvisoryResult {
  if (!options.completeUnfilteredRun) return { ok: true, skipped: true };
  const fail = (detail: string): PublishAdvisoryResult => ({
    ok: false,
    reason: "advisory-unavailable",
    next: advisoryUnavailableNext,
    detail,
  });

  if (options.commonBytes.length === 0) return fail("Empty canonical repository common path.");
  const ttlSeconds = options.ttlSeconds ?? defaultAdvisoryTtlSeconds;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0)
    return fail("Advisory ttl_seconds must be a positive integer.");
  if (!Number.isFinite(options.minIdleHours) || options.minIdleHours < 0)
    return fail("Advisory min_idle_hours must be finite and non-negative.");

  const rawNowMs = options.nowMs ?? Date.now();
  if (!Number.isFinite(rawNowMs)) return fail("Advisory observation timestamp must be finite.");
  const roundedMs = Math.round(rawNowMs);
  const at = roundedMs / 1000;
  const observedAt = new Date(roundedMs).toISOString();

  const stateDir = options.stateDir ?? defaultAdvisoryDir(options.env);
  if (stateDir === undefined)
    return fail("Cannot determine advisory state directory without XDG_STATE_HOME or HOME.");

  let uid: number | undefined;
  try {
    uid = (options.euid ?? currentUid)();
  } catch {
    uid = undefined;
  }
  if (uid === undefined) return fail("Cannot determine effective user id for advisory cache.");

  const repo = advisoryRepoId(options.commonBytes);
  const eligibleSet = new Set<string>();
  for (const checkoutBytes of options.eligiblePaths) {
    if (checkoutBytes.length === 0) return fail("Empty canonical checkout path.");
    eligibleSet.add(advisoryPathKey(checkoutBytes));
  }
  const eligible = [...eligibleSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const cache: AdvisoryCacheV1 = {
    schema: advisorySchemaVersion,
    repo,
    at,
    observed_at: observedAt,
    ttl_seconds: ttlSeconds,
    min_idle_hours: normalizeMinIdleHours(options.minIdleHours),
    count: eligible.length,
    eligible,
  };
  const payload = JSON.stringify(cache) + "\n";
  const bytes = Buffer.from(payload, "utf8");
  if (bytes.length > advisoryMaxBytes)
    return fail("Advisory payload exceeds " + advisoryMaxBytes + " bytes.");

  const dirResult = openVerifiedAdvisoryDir(stateDir, uid, true);
  if (!dirResult.ok) return fail(dirResult.detail);

  const finalPath = advisoryCachePath(stateDir, options.commonBytes);
  const tempPath = join(stateDir, ".worktree-advisory-" + repo + "." + randomUUID() + ".tmp");
  const openFlags =
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_WRONLY |
    constants.O_NOFOLLOW |
    (process.platform === "linux" ? closeOnExec : 0);

  let fileFd: number | undefined;
  try {
    fileFd = openSync(tempPath, openFlags, 0o600);
    const stat = fstatSync(fileFd, { bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(uid) || (stat.mode & 0o7777n) !== 0o600n)
      throw new Error("Created advisory cache file does not have owner-only mode 0600.");
    writeFileSync(fileFd, bytes);
    fsyncSync(fileFd);
    closeSync(fileFd);
    fileFd = undefined;
    renameSync(tempPath, finalPath);
    fsyncSync(dirResult.fd);
    return { ok: true, skipped: false, path: finalPath, cache };
  } catch (error) {
    if (fileFd !== undefined) {
      try {
        closeSync(fileFd);
      } catch {
        // Ignore close error on cleanup path.
      }
    }
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore temp cleanup error.
    }
    return fail(
      "Failed to publish advisory cache " +
        finalPath +
        ": " +
        (error instanceof Error ? error.message : String(error)),
    );
  } finally {
    try {
      closeSync(dirResult.fd);
    } catch {
      // Ignore dir fd close error.
    }
  }
}

export interface ReadAdvisoryOptions {
  readonly commonBytes: Buffer;
  readonly expectedMinIdleHours?: number;
  readonly stateDir?: string;
  readonly filePath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly nowEpochSec?: number;
  readonly maxTtlSeconds?: number;
  readonly euid?: () => number | undefined;
}

// Safe non-blocking reader matching AO#1102 / schema v1 contract:
// O_RDONLY | O_NOFOLLOW | O_NONBLOCK, lstat === fstat (regular file, nlink === 1,
// uid === euid, (mode & 0o777) === 0o600, size <= 65536). When filePath is not
// externally overridden, verifies the parent directory with openVerifiedAdvisoryDir
// (owned 0700 directory, no symlink). Invalid/expired/unknown caches silently
// return undefined (never throw, never hang, never spawn).
export function readAdvisoryCache(options: ReadAdvisoryOptions): AdvisoryCacheV1 | undefined {
  if (options.commonBytes.length === 0) return undefined;
  const expectedRepo = advisoryRepoId(options.commonBytes);

  let uid: number | undefined;
  try {
    uid = (options.euid ?? currentUid)();
  } catch {
    return undefined;
  }
  if (uid === undefined) return undefined;

  let targetPath = options.filePath;
  if (targetPath === undefined) {
    const dir = options.stateDir ?? defaultAdvisoryDir(options.env);
    if (dir === undefined) return undefined;
    const dirCheck = openVerifiedAdvisoryDir(dir, uid, false);
    if (!dirCheck.ok) return undefined;
    try {
      closeSync(dirCheck.fd);
    } catch {
      // Ignore close error.
    }
    targetPath = advisoryCachePath(dir, options.commonBytes);
  }
  if (!isAbsolute(targetPath) || targetPath.includes("\0")) return undefined;

  let listed: BigIntStats;
  try {
    listed = lstatSync(targetPath, { bigint: true });
  } catch {
    return undefined;
  }
  if (!validOwnedFile(listed, uid)) return undefined;

  let fd: number;
  try {
    const flags =
      constants.O_RDONLY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK |
      (process.platform === "linux" ? closeOnExec : 0);
    fd = openSync(targetPath, flags);
  } catch {
    return undefined;
  }

  let rawText: string;
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (opened.dev !== listed.dev || opened.ino !== listed.ino || !validOwnedFile(opened, uid))
      return undefined;
    const expectedSize = Number(opened.size);
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > advisoryMaxBytes)
      return undefined;
    const buf = Buffer.alloc(advisoryMaxBytes + 1);
    let len = 0;
    for (;;) {
      const n = readSync(fd, buf, len, buf.length - len, null);
      if (n === 0) break;
      len += n;
      if (len > advisoryMaxBytes) return undefined;
    }
    rawText = utf8Fatal.decode(buf.subarray(0, len));
  } catch {
    return undefined;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error.
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const raw = parsed as Record<string, unknown>;

  if (raw.schema !== advisorySchemaVersion) return undefined;
  if (typeof raw.repo !== "string" || !repoHashPattern.test(raw.repo) || raw.repo !== expectedRepo)
    return undefined;
  if (typeof raw.at !== "number" || !Number.isFinite(raw.at)) return undefined;
  if (typeof raw.observed_at !== "string") return undefined;
  const observedMs = parseRfc3339UtcMs(raw.observed_at);
  if (observedMs === undefined || Math.abs(observedMs / 1000 - raw.at) >= 1) return undefined;

  if (
    typeof raw.ttl_seconds !== "number" ||
    !Number.isInteger(raw.ttl_seconds) ||
    raw.ttl_seconds <= 0
  )
    return undefined;
  const effectiveTtl =
    options.maxTtlSeconds === undefined
      ? raw.ttl_seconds
      : Math.min(raw.ttl_seconds, options.maxTtlSeconds);
  if (!(effectiveTtl > 0)) return undefined;

  const nowEpochSec = options.nowEpochSec ?? Date.now() / 1000;
  if (!Number.isFinite(nowEpochSec)) return undefined;
  if (nowEpochSec < raw.at || nowEpochSec - raw.at >= effectiveTtl) return undefined;

  if (
    typeof raw.min_idle_hours !== "number" ||
    !Number.isFinite(raw.min_idle_hours) ||
    raw.min_idle_hours < 0
  )
    return undefined;
  if (
    options.expectedMinIdleHours !== undefined &&
    raw.min_idle_hours !== options.expectedMinIdleHours
  )
    return undefined;

  if (typeof raw.count !== "number" || !Number.isInteger(raw.count) || raw.count < 0)
    return undefined;
  if (!Array.isArray(raw.eligible) || raw.eligible.length !== raw.count) return undefined;

  const eligible: string[] = [];
  for (let i = 0; i < raw.eligible.length; i++) {
    const item: unknown = raw.eligible[i];
    if (typeof item !== "string" || !pathKeyPattern.test(item)) return undefined;
    const prev = eligible[i - 1];
    if (prev !== undefined && prev >= item) return undefined;
    eligible.push(item);
  }

  return {
    schema: advisorySchemaVersion,
    repo: raw.repo,
    at: raw.at,
    observed_at: raw.observed_at,
    ttl_seconds: raw.ttl_seconds,
    min_idle_hours: raw.min_idle_hours,
    count: raw.count,
    eligible,
  };
}

// Compute effective advisory count after excluding the caller's own checkout
// (matching cwd or any ancestor of cwd against the truncated 16-hex path keys).
export function effectiveAdvisoryCount(cache: AdvisoryCacheV1, cwdCanonicalBytes: Buffer): number {
  if (cache.count <= 0 || cwdCanonicalBytes.length === 0 || cwdCanonicalBytes[0] !== 0x2f)
    return cache.count;
  const eligible = new Set(cache.eligible);
  let end = cwdCanonicalBytes.length;
  while (end > 1 && cwdCanonicalBytes[end - 1] === 0x2f) end--;
  let slice = cwdCanonicalBytes.subarray(0, end);
  for (;;) {
    if (eligible.has(advisoryPathKey(slice))) return Math.max(0, cache.count - 1);
    if (slice.length === 1 && slice[0] === 0x2f) break;
    const slash = slice.lastIndexOf(0x2f);
    if (slash < 0) break;
    slice = slash === 0 ? Buffer.from([0x2f]) : slice.subarray(0, slash);
  }
  return cache.count;
}
