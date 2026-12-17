import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { fingerprint, isTimestamp, writeRecord } from "../shared/index.ts";
import { runCommand } from "../shared/process.ts";
import { present, refuse } from "./layout.ts";
import { changeRequestId } from "./links.ts";
import { directory, pinRecords } from "./query.ts";
import { invalidRecord, record } from "./records.ts";
import type {
  ChangeRequestResolver,
  ChangeRequestState,
  EvidenceManifestV2,
  MaintenanceIssue,
  Retention,
  PinRecord,
  PruneOptions,
  StoreConfig,
} from "./types.ts";

export const DAY = 86400000;
export function policy(config: StoreConfig): import("./types.ts").RetentionConfig {
  const values = {
    mergedDays: config.retention?.mergedDays ?? 30,
    closedDays: config.retention?.closedDays ?? 14,
    openInactiveDays: config.retention?.openInactiveDays ?? 21,
    unlinkedDays: config.retention?.unlinkedDays ?? 14,
    minWorktreeGoneDays: config.retention?.minWorktreeGoneDays ?? 7,
    incomingStaleMinutes: config.retention?.incomingStaleMinutes ?? 10,
    quarantineHours: config.retention?.quarantineHours ?? 24,
    defaultPinDays: config.retention?.defaultPinDays ?? 180,
    receiptDays: config.retention?.receiptDays ?? 7,
  };
  for (const n of Object.values(values))
    if (!Number.isSafeInteger(n) || n <= 0)
      refuse(
        "EVIDENCE_CONFIG",
        "Invalid retention interval.",
        "Use positive whole retention intervals.",
      );
  return values;
}

export function list(dir: string): string[] {
  if (!present(dir)) return [];
  if (!lstatSync(dir).isDirectory()) invalidRecord(dir);
  return readdirSync(dir)
    .filter((n) => !n.startsWith("."))
    .sort();
}

export function stamp(path: string): { dev: string; ino: string; size: string; mtime_ns: string } {
  const s = lstatSync(path, { bigint: true });
  return {
    dev: String(s.dev),
    ino: String(s.ino),
    size: String(s.size),
    mtime_ns: String(s.mtimeNs),
  };
}

function preserved(path: string, issues?: MaintenanceIssue[]) {
  issues?.push({
    path,
    code: "EVIDENCE_IO",
    message: "Preserved record moved aside for inspection. Review it before restoring it.",
  });
}
export function entries(dir: string, valid: RegExp, issues?: MaintenanceIssue[]): string[] {
  return list(dir).filter((name) => {
    if (name.endsWith(".invalid")) preserved(join(dir, name), issues);
    return valid.test(name);
  });
}

export function pins(
  base: string,
  issues?: MaintenanceIssue[],
): { pin: PinRecord; path: string; stamp: ReturnType<typeof stamp> }[] {
  if (issues)
    for (const name of list(base))
      if (name.endsWith(".invalid")) preserved(join(base, name), issues);
  return pinRecords(base, undefined, (path) => preserved(path, issues)).map(({ pin, path }) => ({
    pin,
    path,
    stamp: stamp(path),
  }));
}

export type Cache = ChangeRequestState & { checkedAt: string };
export function readCache(path: string): Cache | undefined {
  const data = record(path);
  if (!data) return undefined;
  const c = data as unknown as Cache;
  if (
    !["merged", "closed", "open", "unknown"].includes(c.state) ||
    !isTimestamp(c.checkedAt) ||
    [c.updatedAt, c.mergedAt, c.closedAt].some((v) => v !== undefined && !isTimestamp(v))
  )
    invalidRecord(path);
  return c;
}

function cache(base: string, id: string) {
  return readCache(join(base, "links/change-request", id, ".cr-state.json"));
}

export function links(
  base: string,
  id: string,
): { cr: string; path: string; data: Record<string, unknown>; stamp: ReturnType<typeof stamp> }[] {
  const dir = join(base, "links/change-request");
  return list(dir).flatMap((cr) => {
    const folder = join(dir, cr);
    if (!lstatSync(folder).isDirectory() || changeRequestId({ changeRequest: cr }) !== cr)
      invalidRecord(folder);
    const path = join(folder, id + ".json");
    const data = record(path);
    if (!data) return [];
    if (data.runId !== id || !isTimestamp(data.linkedAt)) invalidRecord(path);
    return [{ cr, path, data, stamp: stamp(path) }];
  });
}

// Keep the read-only prediction and the deletion decision on the same clock.
export function schedule(
  base: string,
  m: EvidenceManifestV2,
  config: StoreConfig,
  now: number,
  states: Cache[],
  apply: boolean,
  active: Retention["pins"],
): { expiry: number; priority: number; changeRequest: Retention["changeRequest"] } {
  const rules = policy(config);
  const created = Date.parse(m.createdAt);
  let changeRequest: Retention["changeRequest"] = null;
  let expiry = created + rules.unlinkedDays * DAY;
  let priority = now - created > 2 * DAY ? 2 : Infinity;
  if (states.length) {
    expiry = -Infinity;
    priority = 1;
    for (const s of states) {
      const merged = s.state === "merged";
      const closed = s.state === "closed";
      const event = merged
        ? (s.mergedAt ?? s.checkedAt)
        : closed
          ? (s.closedAt ?? s.checkedAt)
          : s.updatedAt;
      const start = Math.max(created, event !== undefined ? Date.parse(event) : created);
      const until =
        start +
        DAY * (merged ? rules.mergedDays : closed ? rules.closedDays : rules.openInactiveDays);
      if (until > expiry) {
        expiry = until;
        changeRequest = s.state;
      }
      if (!merged && !closed)
        priority = Math.max(priority, s.state === "open" && now - start > 7 * DAY ? 3 : Infinity);
    }
  } else if (m.source.worktree !== null) {
    const tree = m.source.worktree;
    const dir = directory(base, "links", "worktree", fingerprint(tree));
    const path = join(base, "links/worktree", fingerprint(tree), ".worktree.json");
    const data = dir === undefined ? undefined : record(path);
    if (
      data &&
      (data.path !== tree || (data.goneObservedAt !== null && !isTimestamp(data.goneObservedAt)))
    )
      invalidRecord(path);
    const gone = !present(tree);
    const observed = gone ? (data?.goneObservedAt ?? new Date(now).toISOString()) : null;
    if (apply && data && data.goneObservedAt !== observed)
      writeRecord(path, JSON.stringify({ ...data, goneObservedAt: observed }));
    if (isTimestamp(observed))
      expiry = Math.max(expiry, Date.parse(observed) + rules.minWorktreeGoneDays * DAY);
  }
  for (const pin of active) {
    const until = pin.expiresAt === null ? Infinity : Date.parse(pin.expiresAt);
    if (until > now) priority = Infinity;
    expiry = Math.max(expiry, until);
  }
  return { changeRequest, expiry, priority: expiry <= now && priority < 3 ? 0 : priority };
}

// Priority 3 is emergency only. An unknown state has a scheduled TTL only.
export function retention(
  base: string,
  m: EvidenceManifestV2,
  config: StoreConfig,
  now: number,
  states: Map<string, Cache>,
  apply: boolean,
  deferred?: ReadonlySet<string>,
  active: Retention["pins"] = [],
): { expiry: number; priority: number } {
  const resolved: Cache[] = [];
  for (const { cr } of links(base, m.runId)) {
    const state = states.get(cr) ?? cache(base, cr) ?? { state: "unknown", checkedAt: m.createdAt };
    if (deferred?.has(cr) === true && state.state === "unknown")
      return { expiry: Infinity, priority: Infinity };
    resolved.push(state);
  }
  return schedule(base, m, config, now, resolved, apply, active);
}

type Update = { path: string; before: string; value: Cache };
export interface Resolution {
  updates: Map<string, Update>;
  deferred: Set<string>;
  last?: string;
}

function normalized(answer: ChangeRequestState | undefined, now: number): Cache {
  if (!answer || !["open", "unknown", "merged", "closed"].includes(answer.state))
    throw new Error("Invalid state. Use open, unknown, merged or closed.");
  const value: Cache = { state: answer.state, checkedAt: new Date(now).toISOString() };
  for (const field of ["mergedAt", "closedAt", "updatedAt"] as const) {
    const raw = answer[field];
    if (raw === undefined) continue;
    if (
      typeof raw !== "string" ||
      !/(?:Z|\+00:00)$/u.test(raw) ||
      !Number.isFinite(Date.parse(raw))
    )
      throw new Error("Invalid " + field + ". Supply a UTC timestamp ending in Z or +00:00.");
    if (
      field === "updatedAt" ||
      (field === "mergedAt" && value.state === "merged") ||
      (field === "closedAt" && value.state === "closed")
    )
      value[field] = new Date(raw).toISOString();
  }
  if (value.state === "merged") value.mergedAt ??= value.checkedAt;
  if (value.state === "closed") value.closedAt ??= value.checkedAt;
  return value;
}

export function resolverSettings(
  defaults: PruneOptions["resolver"],
  override: PruneOptions["resolver"],
): {
  enabled: boolean;
  callback: ChangeRequestResolver | undefined;
  command: string[] | null | undefined;
  batchSize: number;
  timeoutMs: number;
} {
  const config = typeof defaults === "function" ? undefined : defaults;
  const options = typeof override === "function" ? undefined : override;
  const callback =
    typeof override === "function"
      ? override
      : typeof defaults === "function" && options?.mode === undefined
        ? defaults
        : undefined;
  const commandMode = (options?.mode ?? config?.mode) === "command";
  return {
    enabled: callback !== undefined || commandMode,
    callback,
    command: options?.command === undefined ? config?.command : options.command,
    batchSize: options?.batchSize ?? config?.batchSize ?? 50,
    timeoutMs: options?.timeoutMs ?? config?.timeoutMs ?? 5000,
  };
}

export async function resolveStates(
  base: string,
  repo: string,
  resolver: ReturnType<typeof resolverSettings>,
  now: number,
  end: number,
  issues: MaintenanceIssue[],
): Promise<Resolution> {
  const result: Resolution = { updates: new Map(), deferred: new Set() };
  if (!resolver.enabled) return result;
  const { batchSize, timeoutMs, command, callback } = resolver;
  if (
    !Number.isSafeInteger(batchSize) ||
    batchSize <= 0 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    (callback === undefined && (command?.[0] ?? "") === "")
  )
    refuse(
      "EVIDENCE_CONFIG",
      "Invalid resolver settings.",
      "Provide a command argv and positive batchSize and timeoutMs.",
    );
  const dir = join(base, "links/change-request");
  const last = record(join(base, "prune-cursor.json"))?.resolver;
  const ids = list(dir);
  const start = typeof last === "string" ? ids.findIndex((id) => id > last) : -1;
  const ordered = start > 0 ? [...ids.slice(start), ...ids.slice(0, start)] : ids;
  let i = 0;
  while (i < ordered.length && Date.now() < end) {
    const refs: { repo: string; id: string }[] = [];
    while (i < ordered.length && refs.length < batchSize && Date.now() < end) {
      const id = ordered[i++] as string;
      const path = join(dir, id);
      const pointers = entries(path, /\.json$/u);
      if (!pointers.length) continue;
      const old = cache(base, id);
      if (
        old?.state === "merged" ||
        (old?.state === "closed" &&
          !pointers.some((name) => String(record(join(path, name))?.linkedAt) > old.checkedAt))
      )
        continue;
      refs.push({ repo, id });
    }
    if (!refs.length) continue;
    const files = refs.map(({ id }) => {
      const path = join(dir, id, ".cr-state.json");
      return { id, path, before: present(path) ? JSON.stringify(stamp(path)) : "" };
    });
    const timeout = Math.max(1, Math.min(timeoutMs, end - Date.now()));
    let timer: NodeJS.Timeout | undefined;
    try {
      const answers = await Promise.race([
        callback !== undefined
          ? callback(refs)
          : runCommand(command ?? [], JSON.stringify(refs), timeout).then(
              (out) =>
                new Map(Object.entries(JSON.parse(out) as Record<string, ChangeRequestState>)),
            ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Resolver timed out.")), timeout);
        }),
      ]);
      for (const { id, path, before } of files) {
        const key = JSON.stringify([repo, id]);
        try {
          if (!answers.has(key)) continue;
          const value = normalized(answers.get(key), now);
          if (value.state !== "unknown") result.updates.set(id, { path, before, value });
        } catch (error) {
          result.deferred.add(id);
          issues.push({
            path,
            code: "EVIDENCE_RESOLVER_FAILED",
            message: key + " " + String(error),
          });
        }
      }
    } catch (error) {
      for (const { id } of refs) result.deferred.add(id);
      issues.push({
        path: dir,
        code: "EVIDENCE_RESOLVER_FAILED",
        message:
          "Resolution failed for " +
          refs.map((x) => x.id).join(", ") +
          ". " +
          String(error) +
          ". Retry with a working resolver.",
      });
    } finally {
      clearTimeout(timer);
    }
  }
  if (i < ordered.length) {
    for (const id of ordered.slice(i)) result.deferred.add(id);
    const previous = ordered[i - 1];
    if (previous !== undefined) result.last = previous;
  }
  return result;
}
