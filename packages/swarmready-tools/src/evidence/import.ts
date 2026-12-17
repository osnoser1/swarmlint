import { lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import { fingerprint, parseReceipt, ToolError } from "../shared/index.ts";
import { guard, importFiles, type Links } from "./ingest.ts";
import { cancelled, refuse } from "./layout.ts";
import { changeRequestId, usage } from "./links.ts";
import { SHA } from "./payload.ts";
import { directory, entries, live } from "./query.ts";
import { RUN_ID } from "./reservation.ts";
import { readCache, schedule } from "./retention.ts";
import type {
  CommittedRun,
  ImportOptions,
  ImportPlanEntry,
  ImportReport,
  PutOptions,
  StoreConfig,
} from "./types.ts";

/** What an import adds to a put: the bounded source time, its digest and links. */
export interface ImportSpec {
  sourceDigest: string;
  createdAt: number;
  links: Links | undefined;
  /** Set by the writer when a completed receipt replayed an earlier import. */
  replayed?: boolean;
}

export interface ImportContext {
  repo: string;
  config: StoreConfig;
  /** The repo directory, opened the way readers open it. */
  base: () => string;
}

/** The put path an import reuses: its validation and its single write path. */
export interface ImportWriter {
  validate(options: PutOptions): { limit: number };
  publish(options: PutOptions, paths: string[], spec: ImportSpec): Promise<CommittedRun>;
}

// An explicit zone is required: Date.parse reads a zoneless time as local time.
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/u;

// These refuse one entry. Any other failure stops the import.
const ENTRY_CODES = new Set([
  "EVIDENCE_USAGE",
  "EVIDENCE_INVALID_INPUT",
  "EVIDENCE_RESTRICTED",
  "EVIDENCE_RUN_TOO_LARGE",
  "EVIDENCE_IN_PROGRESS",
  "EVIDENCE_IDEMPOTENCY_MISMATCH",
  "EVIDENCE_RECOVERY_REQUIRED",
]);

function invalid(reason: string, action: string): never {
  refuse("EVIDENCE_INVALID_INPUT", reason, action);
}

/**
 * The source's recorded time in milliseconds. Digits past the millisecond
 * round up, so the stored time is never earlier than the source's. A time
 * later than `now` or before 1970 is refused.
 */
export function sourceTime(value: unknown, now: number): number {
  const match = typeof value === "string" ? TIMESTAMP.exec(value) : null;
  const action = "Pass the creation time the source recorded, as ISO 8601 with Z or an offset.";
  const [, stamp = "", digits = "", zone = ""] = match ?? [];
  const seconds = Date.parse(stamp + zone);
  if (match === null || !Number.isFinite(seconds))
    invalid("Invalid createdAt " + JSON.stringify(value) + ".", action);
  const time =
    seconds + Number(digits.slice(0, 3).padEnd(3, "0")) + (/[1-9]/u.test(digits.slice(3)) ? 1 : 0);
  if (time > now)
    invalid(
      "createdAt " + String(value) + " is later than the import.",
      "Pass the creation time the source recorded; it cannot be in the future.",
    );
  if (time < 0) invalid("createdAt " + String(value) + " is before 1970.", action);
  return time;
}

// Entries come from untrusted JSON. Read each field as unknown and check it
// before use, so no cast asserts a shape the data may not have.
function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

function strings(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item !== ""))
    invalid("Invalid " + name + ".", "Pass " + name + " as an array of nonempty paths.");
  return value as string[];
}

function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(root === "/" ? "/" : root + "/");
}

/** The run that already holds this source, through the import index or a completed receipt. */
function existing(base: string, digest: string) {
  for (const name of entries(directory(base, "links", "import", digest))) {
    const id = name.slice(0, -".json".length);
    if (name.endsWith(".json") && RUN_ID.test(id) && live(base, id))
      return { runId: id, indexed: true, pruned: false };
  }
  const receipt = parseReceipt(
    join(base, "idempotency", fingerprint("import:" + digest) + ".json"),
  );
  const runId = receipt?.state === "completed" ? field(receipt.data, "runId") : undefined;
  if (receipt?.command !== "import" || typeof runId !== "string" || !RUN_ID.test(runId))
    return undefined;
  return { runId, indexed: false, pruned: !live(base, runId) };
}

/** Expiry from the same schedule prune uses, for a run with no pin yet. */
function expiry(
  base: string,
  config: StoreConfig,
  createdAt: string,
  cr: string | null,
  now: number,
) {
  const states =
    cr === null
      ? []
      : [
          readCache(join(base, "links/change-request", cr, ".cr-state.json")) ?? {
            state: "unknown" as const,
            checkedAt: createdAt,
          },
        ];
  return schedule(base, createdAt, null, config, now, states, false, []).expiry;
}

function root(path: unknown): string {
  const action = "Set --root (API: root) to the existing directory that holds the source evidence.";
  if (typeof path !== "string" || !path) usage("Supply an import root.", action);
  try {
    const real = realpathSync(path);
    if (lstatSync(real).isDirectory()) return real;
  } catch {
    // Reported below with the same recovery as a missing directory.
  }
  return invalid("Missing import root " + path + ".", action);
}

function optional(value: unknown, name: string): string | undefined {
  if (value === undefined || (typeof value === "string" && value !== "")) return value;
  return invalid("Invalid " + name + ".", "Pass " + name + " as a nonempty string or omit it.");
}

interface Batch {
  context: ImportContext;
  options: ImportOptions;
  writer: ImportWriter;
  base: string;
  root: { real: string; requested: string };
  now: number;
  seen: Map<string, number>;
  warnings: ImportReport["warnings"];
}

// Each row is one literal in the declared key order of ImportPlanEntry.
async function plan(batch: Batch, index: number, entry: unknown): Promise<ImportPlanEntry> {
  const { context, options, writer, base, root, now, seen } = batch;
  const apply = options.apply === true;
  const digest = field(entry, "sourceDigest");
  if (typeof digest !== "string" || !SHA.test(digest))
    invalid(
      "Invalid sourceDigest.",
      "Pass the lowercase hex SHA-256 of the source record as sourceDigest.",
    );
  const sourceDigest = digest;
  const first = seen.get(digest);
  if (first !== undefined)
    return {
      index,
      sourceDigest,
      action: "skip-duplicate",
      reason: "Duplicate of entry " + first + " in this import.",
    };
  const prior = existing(base, digest);
  if (prior !== undefined && (!apply || prior.indexed || prior.pruned))
    return {
      index,
      sourceDigest,
      action: "skip-duplicate",
      runId: prior.runId,
      reason: prior.pruned
        ? "Imported earlier as run " + prior.runId + ", which prune has since removed."
        : "Already imported as run " + prior.runId + ".",
    };
  const createdAt = sourceTime(field(entry, "createdAt"), now);
  const producer = optional(field(entry, "producer"), "producer");
  const changeRequest = optional(field(entry, "changeRequest"), "changeRequest");
  const files = strings(field(entry, "files"), "files");
  const listed = field(entry, "links") ?? [];
  if (!Array.isArray(listed))
    invalid("Invalid links.", "Pass links as an array of { path, target } objects.");
  const links = listed.map((link: unknown) => {
    const path = field(link, "path");
    const target = field(link, "target");
    if (typeof path !== "string" || typeof target !== "string")
      invalid("Invalid link.", "Give each link a string path and target.");
    return { path, target };
  });
  if (!files.length && !links.length)
    invalid("Entry " + index + " has no files or links.", "Supply files, links or both.");
  const extensions = field(entry, "extensions");
  if (
    extensions !== undefined &&
    (typeof extensions !== "object" || extensions === null || Array.isArray(extensions))
  )
    invalid("Invalid extensions.", "Pass extensions as a JSON object.");
  const requested = resolve(root.requested, optional(field(entry, "base"), "base") ?? ".");
  let real = "";
  try {
    real = realpathSync(requested);
  } catch {
    // Reported below with the outside case.
  }
  if (!real || !lstatSync(real).isDirectory() || !inside(real, root.real))
    invalid(
      "Entry base " + requested + " is missing or outside the import root.",
      "Set the entry base to an existing directory inside " + root.requested + ".",
    );
  const put: PutOptions = {
    producer: producer ?? "",
    base: requested,
    idempotencyKey: "import:" + digest,
    ...(changeRequest === undefined ? {} : { changeRequest }),
    ...(options.actor === undefined ? {} : { actor: options.actor }),
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    ...(extensions === undefined ? {} : { extensions: extensions as Record<string, unknown> }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
  const { limit } = writer.validate(put);
  const linked = links.length ? { root: root.requested, links } : undefined;
  const iso = new Date(createdAt).toISOString();
  const cr = changeRequestId(changeRequest === undefined ? {} : { changeRequest });
  const until = expiry(base, context.config, iso, cr, now);
  const expiresAt = until === Infinity ? null : new Date(until).toISOString();
  const prunable = until <= now;
  if (!apply) {
    // Read every input through the checks a write applies, without staging.
    const policy = context.config.policy;
    await importFiles(undefined, files, limit, requested, real, {}, linked, (key, source) =>
      guard(policy, key, source),
    );
    seen.set(digest, index);
    return { index, sourceDigest, action: "import", createdAt: iso, expiresAt, prunable };
  }
  const spec: ImportSpec = { sourceDigest, createdAt, links: linked };
  const run = await writer.publish(put, files, spec);
  seen.set(digest, index);
  if (spec.replayed === true)
    return {
      index,
      sourceDigest,
      action: "skip-duplicate",
      runId: run.runId,
      reason: "Already imported as run " + run.runId + ".",
    };
  batch.warnings.push(...run.warnings);
  return {
    index,
    sourceDigest,
    action: "import",
    createdAt: iso,
    expiresAt,
    prunable,
    runId: run.runId,
  };
}

export async function importEntries(
  context: ImportContext,
  options: ImportOptions,
  writer: ImportWriter,
): Promise<ImportReport> {
  if (!Array.isArray(options.entries))
    usage("Supply entries as an array.", "Pass one object per source record in entries.");
  const report: ImportReport = {
    repo: context.repo,
    applied: options.apply === true,
    changes: 0,
    entries: [],
    warnings: [],
  };
  const batch: Batch = {
    context,
    options,
    writer,
    root: { real: root(options.root), requested: resolve(options.root) },
    base: context.base(),
    now: Date.now(),
    seen: new Map(),
    warnings: report.warnings,
  };
  for (const [index, entry] of options.entries.entries()) {
    cancelled(options.signal);
    let row: ImportPlanEntry;
    try {
      row = await plan(batch, index, entry);
    } catch (error) {
      if (!(error instanceof ToolError) || !ENTRY_CODES.has(error.code)) throw error;
      const digest = field(entry, "sourceDigest");
      row = {
        index,
        sourceDigest: typeof digest === "string" ? digest : "",
        action: "reject",
        code: error.code,
        reason: error.message,
        nextAction: error.nextAction,
      };
    }
    if (row.action === "import" && row.runId !== undefined) report.changes++;
    report.entries.push(row);
  }
  return report;
}
