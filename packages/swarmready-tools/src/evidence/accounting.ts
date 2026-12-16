import { randomUUID } from "node:crypto";
import { opendirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { atomicWrite, isTimestamp, readOptional, ToolError, uuidv7 } from "../shared/index.ts";
import { flush, present, subdir } from "./layout.ts";
import { locked, RUN_ID, STAGE } from "./reservation.ts";
import type { EvidenceWarning, StoreConfig } from "./types.ts";

export const PRODUCER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const EVENT = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const COUNTER = /^agent_evidence_[a-z0-9_]+_total$/u;

/** The configured pending-marker threshold, refusing a non-positive value. */
export function threshold(config: StoreConfig): number {
  const value = config.pendingMarkerThreshold ?? 256;
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new ToolError(
      "EVIDENCE_CONFIG",
      "Invalid pendingMarkerThreshold " + String(value) + ".",
      "Set pendingMarkerThreshold to a positive integer, such as 256.",
    );
  return value;
}

/**
 * Persist one diagnostics fragment per counter for an operation, with its
 * increments summed. Maintenance folds the fragments into status.json.
 */
export function recordCounters(base: string, counters: ReadonlyMap<string, number>): void {
  for (const [name, value] of counters)
    if (value > 0)
      atomicWrite(
        join(subdir(base, "diagnostics"), uuidv7() + ".json"),
        JSON.stringify({ version: 1, name, value, createdAt: new Date().toISOString() }),
        "create",
      );
}

interface Delta {
  version: 1;
  runId: string;
  stage: string;
  producer: string;
  logicalBytes: number;
}

interface Event {
  version: 1;
  name: string;
  value: number;
}

interface Snapshot {
  [extra: string]: unknown;
  version: 1;
  repo: string;
  generation: string;
  asOf: string | null;
  runs: number;
  logicalBytes: number;
  byProducer: Record<string, { runs: number; logicalBytes: number }>;
  counters: Record<string, number>;
  folded: string[];
  foldedEvents: string[];
}

function parse<T>(
  text: string | undefined,
  valid: (value: Record<string, unknown>) => boolean,
): T | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && valid(value as Record<string, unknown>)
      ? (value as T)
      : undefined;
  } catch {
    return undefined;
  }
}

const isRunId = (value: unknown) => typeof value === "string" && RUN_ID.test(value);
const isEvent = (value: unknown) => typeof value === "string" && EVENT.test(value);

function counts(value: unknown) {
  return (
    value === undefined ||
    (typeof value === "object" &&
      value !== null &&
      Object.entries(value).every(([k, v]) => COUNTER.test(k) && Number.isSafeInteger(v)))
  );
}

function unsupported(path: string): never {
  throw new ToolError(
    "EVIDENCE_IO",
    "Unsupported status snapshot " + path + ".",
    "swarmready evidence reconcile --apply",
  );
}

/** Read at most `limit` record names without listing or sorting the whole directory. */
function names(dir: string, limit: number): string[] {
  const found: string[] = [];
  const handle = opendirSync(dir);
  try {
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (found.length >= limit) break;
      // Skip atomicWrite temporaries, which start with a dot.
      if (!entry.name.startsWith(".") && entry.name.endsWith(".json")) found.push(entry.name);
    }
  } finally {
    handle.closeSync();
  }
  return found;
}

/**
 * Whether the deletion journal may still restore a run. A journal this version
 * cannot read protects every run.
 */
export function journaled(base: string): (runId: string) => boolean {
  const text = readOptional(join(base, "gc.pending.json"));
  if (text === undefined) return () => false;
  const journal = parse<{ entries: unknown[] }>(
    text,
    (j) => j.version === 1 && Array.isArray(j.entries),
  );
  if (journal === undefined) return () => true;
  const ids = new Set<string>();
  for (const entry of journal.entries) {
    const { kind, runId } = (typeof entry === "object" && entry !== null ? entry : {}) as {
      kind?: unknown;
      runId?: unknown;
    };
    if (kind === "blob") continue;
    if (kind !== "run" || typeof runId !== "string") return () => true;
    ids.add(runId);
  }
  return (id) => ids.has(id);
}

/**
 * Fold at most `batch` status deltas and `batch` diagnostics fragments into
 * status.json under the repo lock. The snapshot lists the folded IDs until the
 * next fold has removed those records, so a reader that skips listed IDs never
 * counts one twice. `observe` runs after a delta's manifest was not found.
 */
export function fold(
  base: string,
  repo: string,
  batch: number,
  observe?: (runId: string) => void,
): void {
  const path = join(base, "status.json");
  const deltas = subdir(base, "status-deltas");
  const diagnostics = subdir(base, "diagnostics");
  const text = readOptional(path);
  const previous = parse<Snapshot>(
    text,
    (s) =>
      s.version === 1 &&
      Number.isSafeInteger(s.runs) &&
      Number.isSafeInteger(s.logicalBytes) &&
      typeof s.byProducer === "object" &&
      s.byProducer !== null &&
      Array.isArray(s.folded) &&
      s.folded.every(isRunId) &&
      (s.foldedEvents === undefined ||
        (Array.isArray(s.foldedEvents) && s.foldedEvents.every(isEvent))) &&
      counts(s.counters),
  );
  if (text !== undefined && previous === undefined) unsupported(path);
  const retired = [...(previous?.folded ?? [])];
  const retiredEvents = [...(previous?.foldedEvents ?? [])];
  for (const id of retired) rmSync(join(deltas, id + ".json"), { force: true });
  for (const id of retiredEvents) rmSync(join(diagnostics, id + ".json"), { force: true });
  if (retired.length > 0) flush(deltas);
  if (retiredEvents.length > 0) flush(diagnostics);
  const next: Snapshot = {
    runs: 0,
    logicalBytes: 0,
    byProducer: {},
    asOf: null,
    ...previous,
    counters: { ...previous?.counters },
    version: 1,
    repo,
    generation: randomUUID(),
    folded: [],
    foldedEvents: [],
  };
  const restorable = journaled(base);
  for (const name of names(deltas, batch)) {
    const id = name.slice(0, -5);
    if (!RUN_ID.test(id)) continue;
    const delta = parse<Delta>(
      readOptional(join(deltas, name)),
      (d) =>
        d.version === 1 &&
        d.runId === id &&
        typeof d.stage === "string" &&
        STAGE.test(d.stage) &&
        typeof d.producer === "string" &&
        PRODUCER.test(d.producer) &&
        Number.isSafeInteger(d.logicalBytes),
    );
    // Preserve records this version cannot interpret.
    if (delta === undefined) continue;
    const live = () => present(join(base, "runs", id, "manifest.json"));
    let counted = live();
    if (!counted) {
      observe?.(id);
      // An unpublished stage or a restorable deletion may still publish this run.
      if (present(join(base, "incoming", delta.stage)) || restorable(id)) continue;
      // Publication renames the run before it removes the stage, so a stage
      // that vanished after the first check may belong to a run that is now live.
      counted = live();
    }
    if (counted) {
      next.runs++;
      next.logicalBytes += delta.logicalBytes;
      const producer = Object.hasOwn(next.byProducer, delta.producer)
        ? next.byProducer[delta.producer]
        : undefined;
      next.byProducer[delta.producer] = {
        runs: (producer?.runs ?? 0) + 1,
        logicalBytes: (producer?.logicalBytes ?? 0) + delta.logicalBytes,
      };
      if (next.asOf === null || id > next.asOf) next.asOf = id;
    }
    // A delta whose run neither exists nor can return is discarded.
    next.folded.push(id);
  }
  for (const name of names(diagnostics, batch)) {
    const id = name.slice(0, -5);
    if (!EVENT.test(id)) continue;
    const event = parse<Event>(
      readOptional(join(diagnostics, name)),
      (e) =>
        e.version === 1 &&
        typeof e.name === "string" &&
        COUNTER.test(e.name) &&
        Number.isSafeInteger(e.value) &&
        (e.value as number) > 0,
    );
    if (event === undefined) continue;
    next.counters[event.name] =
      (Object.hasOwn(next.counters, event.name) ? (next.counters[event.name] ?? 0) : 0) +
      event.value;
    next.foldedEvents.push(id);
  }
  if (next.folded.length + next.foldedEvents.length + retired.length + retiredEvents.length === 0)
    return;
  atomicWrite(path, JSON.stringify(next));
  for (const id of next.folded) rmSync(join(deltas, id + ".json"), { force: true });
  for (const id of next.foldedEvents) rmSync(join(diagnostics, id + ".json"), { force: true });
  flush(deltas);
  flush(diagnostics);
}

const PRUNE_INTERVAL_MS = 300000;

/** Claim the next rate-limited prune request without a lock. */
export function requestPrune(base: string, now = Date.now()): boolean {
  const dir = subdir(base, "prune-requests");
  const names = readdirSync(dir)
    .filter((name) => /^\d{12}\.json$/u.test(name))
    .sort();
  const latest = names[names.length - 1];
  const sequence = latest === undefined ? 0 : Number(latest.slice(0, 12));
  const request = parse<{ createdAt: string }>(
    latest === undefined ? undefined : readOptional(join(dir, latest)),
    (r) => isTimestamp(r.createdAt),
  );
  if (request !== undefined && now - Date.parse(request.createdAt) < PRUNE_INTERVAL_MS)
    return false;
  return atomicWrite(
    join(dir, String(sequence + 1).padStart(12, "0") + ".json"),
    JSON.stringify({ version: 1, sequence: sequence + 1, createdAt: new Date(now).toISOString() }),
    "create",
  );
}

/**
 * Keep outstanding markers bounded: probe at most threshold + 1 names, then
 * fold one batch when the lock is free, else request a prune.
 */
export async function settle(
  base: string,
  repo: string,
  config: StoreConfig,
): Promise<EvidenceWarning[]> {
  const limit = threshold(config);
  if (names(subdir(base, "status-deltas"), limit + 1).length <= limit) return [];
  try {
    await locked(base, () => fold(base, repo, limit), 0);
    return [];
  } catch (error) {
    requestPrune(base);
    if (error instanceof ToolError && error.code === "EVIDENCE_LOCK_TIMEOUT") return [];
    return [
      {
        code: error instanceof ToolError ? error.code : "EVIDENCE_IO",
        message: "Status deltas remain unfolded: " + (error as Error).message,
      },
    ];
  }
}
