import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  recordBytes,
  writeRecord,
  fingerprint,
  currentOwner,
  hostId,
  pinId,
  requirePlatform,
  runId,
  ToolError,
} from "../shared/index.ts";
import {
  removeDelta,
  journaled,
  PRODUCER,
  recordCounters,
  settle,
  threshold,
} from "./accounting.ts";
import { checkChain, importFiles, ingest, realBase, type Dir, type Hooks } from "./ingest.ts";
import {
  bindRepo,
  cancelled,
  checkDir,
  describe,
  discard,
  flush,
  preflight,
  present,
  refuse,
  repoDir,
  storeRoot,
  subdir,
  type Binding,
} from "./layout.ts";
import { manifestFor, MAX_MANIFEST_BYTES } from "./records.ts";
import { locked, reserve, RUN_ID, STAGE, type Effects, type Outcome } from "./reservation.ts";
import type {
  CommittedRun,
  EvidenceManifestV2,
  EvidenceStore,
  EvidenceWarning,
  PinRecord,
  Producer,
  PutOptions,
  StoreConfig,
} from "./types.ts";

function usage(reason: string, action: string): never {
  refuse("EVIDENCE_USAGE", reason, action);
}

function quietly(work: () => void) {
  try {
    work();
  } catch {
    // The primary error wins. Reconcile reaps a dead stage or pending receipt.
  }
}

function day(id: string) {
  return id.slice(0, 4) + "-" + id.slice(4, 6) + "-" + id.slice(6, 8);
}

function summary(m: EvidenceManifestV2) {
  const { agentRunId } = m.actor;
  return {
    version: 1,
    runId: m.runId,
    producer: m.producer,
    ...(agentRunId === undefined ? {} : { agentRunId }),
    createdAt: m.createdAt,
    logicalBytes: m.summary.logicalBytes,
    fileCount: m.summary.fileCount,
  };
}

function pointer(base: string, kind: string, key: string, id: string, data: object) {
  writeRecord(join(subdir(base, "links", kind, key), id + ".json"), JSON.stringify(data), "create");
}

const PIN_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}-[a-f0-9]{8}$/u;

// A receipt can only restore the initial pin for this one run. Check its
// identity before creating any paths or pointers during recovery.
function validatePin(value: unknown, id: string): void {
  if (value === null) return;
  const pin = value as Partial<PinRecord> | undefined;
  if (
    pin?.version !== 1 ||
    typeof pin.pinId !== "string" ||
    !PIN_ID.test(pin.pinId) ||
    !Array.isArray(pin.runIds) ||
    pin.runIds.length !== 1 ||
    pin.runIds[0] !== id
  )
    throw new ToolError(
      "EVIDENCE_RECOVERY_REQUIRED",
      "Invalid planned pin for " + id + ".",
      "swarmready evidence reconcile --apply",
    );
}

// Publish the remaining immutable pointers and the planned pin. Every write is
// no-clobber, so a retry that completes a crashed attempt repeats it safely.
function index(base: string, m: EvidenceManifestV2, pin: PinRecord | null, recovering: boolean) {
  validatePin(pin, m.runId);
  const record = summary(m);
  const { runId: id, producer, source } = m;
  if (recovering) pointer(base, "by-day", day(id), id, record);
  pointer(base, "producer", producer, id, record);
  if (m.actor.agentRunId !== undefined)
    pointer(base, "agent", fingerprint(m.actor.agentRunId), id, record);
  if (source.branch !== null) pointer(base, "branch", fingerprint(source.branch), id, record);
  if (source.worktree !== null) {
    const hash = fingerprint(source.worktree);
    pointer(base, "worktree", hash, id, record);
    const meta = join(base, "links/worktree", hash, ".worktree.json");
    if (!present(meta))
      writeRecord(
        meta,
        JSON.stringify({ version: 1, path: source.worktree, goneObservedAt: null }),
        "create",
      );
  }
  if (source.headSha !== null) pointer(base, "commit", source.headSha, id, record);
  // Install protection first, then recheck the run, so a concurrent prune
  // either sees the protection after its move or this attempt withdraws it.
  const created: string[] = [];
  const cr = source.initialChangeRequest;
  if (cr !== null) {
    const path = join(subdir(base, "links", "change-request", cr), id + ".json");
    if (writeRecord(path, JSON.stringify({ ...record, linkedAt: m.createdAt }), "create"))
      created.push(path);
  }
  if (pin) {
    const path = join(subdir(base, "pins"), pin.pinId + ".json");
    if (writeRecord(path, JSON.stringify(pin), "create")) created.push(path);
  }
  if ((cr !== null || pin) && !present(join(base, "runs", id, "manifest.json"))) {
    for (const path of created) rmSync(path, { force: true });
    throw new ToolError(
      "EVIDENCE_RUN_NOT_FOUND",
      "Run " + id + " was removed while its pin or change-request link was written.",
      "Rerun the producer with a new idempotency key.",
    );
  }
}

function stagePath(base: string, name: unknown) {
  return typeof name === "string" && STAGE.test(name) ? join(base, "incoming", name) : undefined;
}

/** Complete a dead keyed attempt that published, or roll back one that did not. */
function recover(base: string, effects: Effects): Outcome | undefined {
  const stage = stagePath(base, effects.stage);
  const id = typeof effects.runId === "string" && RUN_ID.test(effects.runId) ? effects.runId : "";
  const manifest = id !== "" ? manifestFor(base, id) : undefined;
  if (manifest !== undefined) {
    index(base, manifest, effects.pin ?? null, true);
    if (stage !== undefined) discard(stage);
    return {
      runId: id,
      resultJson: effects.resultJson,
      result: effects.result,
      ...(effects.failure === undefined ? {} : { failure: effects.failure }),
    };
  }
  // Prune may have moved the run to trash and can still restore it. Keep the
  // receipt pending until the journal resolves the run's fate.
  if (id !== "" && journaled(base)(id))
    throw new ToolError(
      "EVIDENCE_RECOVERY_REQUIRED",
      "Run " + id + " is in the deletion journal, so its fate is unresolved.",
      "Run swarmready evidence reconcile --apply, then retry the same command.",
    );
  if (id !== "") {
    rmSync(join(base, "links", "by-day", day(id), id + ".json"), { force: true });
    removeDelta(base, id);
  }
  if (stage !== undefined) discard(stage);
  return undefined;
}

function changeRequestId(options: PutOptions): string | null {
  const { pr, changeRequest } = options;
  if (pr !== undefined && changeRequest !== undefined)
    usage("Both pr and changeRequest supplied.", "Pass only one of pr or changeRequest.");
  if (pr !== undefined) {
    if (!Number.isSafeInteger(pr) || pr <= 0)
      usage("Invalid pr " + pr + ".", "Pass pr as a positive integer.");
    return "pr-" + pr;
  }
  if (changeRequest === undefined) return null;
  const match = /^([a-z][a-z0-9]*)-([a-z0-9][a-z0-9._-]*)$/u.exec(changeRequest.toLowerCase());
  const kind = match?.[1];
  const suffix = match?.[2];
  if (kind === undefined || suffix === undefined || changeRequest.length > 255)
    usage(
      "Invalid change request " + JSON.stringify(changeRequest) + ".",
      "Pass <kind>-<id>, such as pr-12 or mr-7.",
    );
  if (["pr", "mr", "cr"].includes(kind)) {
    if (!/^[0-9]+$/u.test(suffix))
      usage("Change request " + changeRequest + " needs a number.", "Pass " + kind + "-<number>.");
    return kind + "-" + (suffix.replace(/^0+/u, "") || "0");
  }
  return kind + "-" + suffix;
}

function validate(state: State, options: PutOptions, paths: string[] | undefined) {
  const { config, binding, root } = state;
  const { producer, pin: input, approvalReason } = options;
  const pin =
    input === undefined ? undefined : { ref: input.ref, reason: input.reason, days: input.days };
  const changeRequest = changeRequestId(options);
  const metadata = describe(options, binding, config, root, changeRequest);
  // Measure escaped UTF-8 together. Reserve space for the generated IDs,
  // timestamps, field names and receipt reference in the publication intent.
  const fields = JSON.stringify([
    binding.repo,
    producer,
    changeRequest,
    metadata.actor,
    pin,
    approvalReason,
  ]);
  if (Buffer.byteLength(fields) > recordBytes - 4096)
    refuse(
      "EVIDENCE_INVALID_INPUT",
      "Evidence metadata exceeds the small record limit.",
      "Shorten the pin, actor and approval fields or store large text in evidence files.",
    );

  if (
    options.extensions !== undefined &&
    Buffer.byteLength(JSON.stringify(options.extensions)) > MAX_MANIFEST_BYTES
  )
    refuse(
      "EVIDENCE_INVALID_INPUT",
      "Extension metadata exceeds the manifest limit.",
      "Store large extension data in evidence files.",
    );
  if (!PRODUCER.test(producer) || producer.length > 255)
    usage(
      "Invalid producer " + JSON.stringify(producer) + ".",
      "Use a lowercase kebab-case producer.",
    );
  if (
    pin &&
    (!pin.ref.trim() ||
      !pin.reason.trim() ||
      (pin.days != null &&
        (!Number.isSafeInteger(pin.days) || pin.days <= 0 || pin.days > 2000000)))
  )
    usage("Invalid pin.", "Supply ref, reason, and whole days from 1 to 2000000, or null.");
  const ceiling = config.quotas?.maxRunCeilingBytes ?? 1073741824;
  const limit = options.maxBytes ?? config.quotas?.maxRunBytes ?? 134217728;
  if (
    !Number.isSafeInteger(limit) ||
    !Number.isSafeInteger(ceiling) ||
    limit < 0 ||
    limit > ceiling
  )
    usage("Invalid run limit.", "Set maxBytes to nonnegative integer bytes within the ceiling.");
  if (paths?.length === 0) usage("No input files.", "Supply at least one regular file.");
  return { limit, changeRequest, metadata, producer, pin, approvalReason };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonical(record[key])]),
  );
}

function plan(
  pin: { ref: string; reason: string; days: number | null | undefined },
  host: string,
  now: number,
  id: string,
  actor: EvidenceManifestV2["actor"],
): PinRecord {
  const days = pin.days === undefined ? 180 : pin.days;
  return {
    version: 1,
    pinId: pinId(host, now),
    runIds: [id],
    ref: pin.ref,
    reason: pin.reason,
    createdBy: actor.agentRunId ?? actor.sessionId ?? null,
    createdAt: new Date(now).toISOString(),
    expiresAt: days === null ? null : new Date(now + days * 86400000).toISOString(),
  };
}

// Never hand a caller-owned object to the receipt serializer. A getter or a
// custom toJSON could otherwise return a different value on each plan.
function snapshotResult(value: unknown): { json: string; copy: unknown } {
  try {
    const json = JSON.stringify(value);
    const copy: unknown = JSON.parse(json);
    if (isDeepStrictEqual(copy, value)) return { json, copy };
  } catch {
    // Unserializable and lossy values both fail before publication.
  }
  refuse(
    "EVIDENCE_INVALID_INPUT",
    "Keyed results reject null-prototype objects, -0, Date and lossy toJSON methods or getters.",
    "Return data that round-trips through JSON unchanged, or omit idempotencyKey.",
  );
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 1000 ? message.slice(0, 1000) + "…" : message;
}

/** The failure a keyed commitOnError attempt recorded, replayed on retry. */
function producerFailed(runId: string, failure: { message: string }) {
  return Object.assign(
    new ToolError(
      "EVIDENCE_PRODUCER_FAILED",
      "Producer failed: " + failure.message,
      "Fix the producer and rerun with a new idempotency key; run " +
        runId +
        " holds its diagnostics.",
    ),
    { runId },
  );
}

function named(base: string, path: string | undefined) {
  return lstatSync(resolve(base, path ?? ""), { throwIfNoEntry: false })?.isFile() === true;
}

function identity(path: string): Dir {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory())
    refuse(
      "EVIDENCE_INVALID_INPUT",
      "Staged path " + path + " is not a directory.",
      "Leave the producer directory in place.",
    );
  return { path, dev: info.dev, ino: info.ino };
}

interface State {
  root: string;
  config: StoreConfig;
  hooks: Hooks;
  binding: Binding;
}

export function makeStore(config: StoreConfig, hooks: Hooks = {}): EvidenceStore {
  requirePlatform();
  if ((config as Partial<StoreConfig> | undefined)?.policy == null)
    refuse(
      "EVIDENCE_CONFIG",
      "Missing sensitivity policy.",
      "Pass a SensitivityPolicy as policy to createEvidenceStore.",
    );
  threshold(config);
  const root = storeRoot(config, hooks);
  const settings = { ...config };
  return {
    openRepo(selector) {
      const state = { root, config: settings, hooks, binding: bindRepo(selector, settings) };
      return {
        repo: state.binding.repo,
        withDurableRun: (options, produce) => write(state, options, produce),
        putFiles: async (options, paths) => {
          const run = await write(state, options, async () => undefined, paths);
          return {
            runId: run.runId,
            directory: run.directory,
            manifest: run.manifest,
            warnings: run.warnings,
          };
        },
      };
    },
  };
}

async function write<T>(
  state: State,
  options: PutOptions,
  produce: Producer<T>,
  paths?: string[],
): Promise<CommittedRun & { result: T }> {
  const { root, config, hooks, binding } = state;
  const { repo } = binding;
  const { idempotencyKey: key, signal } = options;
  cancelled(signal);
  checkDir(root);
  const {
    limit,
    changeRequest,
    metadata,
    producer,
    pin: requestedPin,
    approvalReason,
  } = validate(state, options, paths);
  const requested =
    paths === undefined ? undefined : resolve(options.base ?? metadata.source.worktree ?? ".");
  // Inspect and copy through the real path, so a symlinked base cannot hide it.
  const putBase = requested === undefined ? undefined : realBase(requested);
  const approved = putBase !== undefined && options.approveSensitive === true;
  if (
    approved &&
    (paths?.length !== 1 || !named(putBase, paths[0]) || !(approvalReason ?? "").trim())
  )
    usage(
      "Invalid sensitivity approval.",
      "Supply one explicit file and a nonempty approvalReason.",
    );
  const base = repoDir(root, repo);
  const stageName = "stage-" + randomUUID();
  const owner = {
    version: 1,
    ...currentOwner(),
    producer,
    ...(metadata.actor.agentRunId === undefined ? {} : { agentRunId: metadata.actor.agentRunId }),
  };
  const command = paths === undefined ? "withDurableRun" : "put";
  const request = fingerprint(
    JSON.stringify(
      canonical([
        command,
        repo,
        metadata,
        producer,
        requestedPin
          ? {
              ref: requestedPin.ref,
              reason: requestedPin.reason,
              days: requestedPin.days === undefined ? 180 : requestedPin.days,
            }
          : null,
        limit,
        options.commitOnError === true,
        options.extensions ?? {},
        approved,
        approved ? approvalReason : null,
        putBase ?? null,
        requested === undefined
          ? null
          : paths?.map((path) => relative(requested, resolve(requested, path))),
      ]),
    ),
  );
  const reservation =
    key === undefined
      ? undefined
      : await reserve(base, key, command, request, (effects) => recover(base, effects));
  const replayed = reservation?.replay;
  if (replayed) {
    const { unfinished, manifest } = replayed;
    // The original attempt failed after publication. Finish its pointers and
    // pin before reporting success; the stage disappears once that is done.
    const left = stagePath(base, unfinished?.stage);
    if (unfinished !== undefined && left !== undefined && present(left))
      await locked(base, () => {
        index(base, manifest, unfinished.pin, true);
        discard(left);
      });
    if (replayed.failure !== undefined) throw producerFailed(replayed.runId, replayed.failure);
    return {
      runId: replayed.runId,
      directory: replayed.directory,
      manifest,
      warnings: [],
      result: replayed.result as T,
    };
  }
  reservation?.plan({ stage: stageName });

  const incoming = join(base, "incoming");
  const stage = join(incoming, stageName);
  const warnings: EvidenceWarning[] = [];
  let phase: "staging" | "published" | "done" = "staging";
  let failure: { error: unknown } | undefined;
  let planned: (Outcome & { pin: PinRecord | null }) | undefined;
  let recorded: string | undefined;
  const counters = new Map<string, number>();
  let run: CommittedRun & { result: T };
  try {
    await hooks.checkpoint?.("receipt");
    preflight(base, config, limit, hooks);
    const host = hostId(root);
    await hooks.checkpoint?.("preflight");
    mkdirSync(stage, { mode: 0o700 });
    const stageDir = identity(stage);
    const dir = subdir(stage, "files");
    writeRecord(join(stage, ".owner.json"), JSON.stringify(owner), "create");
    await hooks.checkpoint?.("stage");
    const extensions: Record<string, unknown> = { ...options.extensions };
    const sources =
      paths && requested !== undefined && putBase !== undefined
        ? await importFiles(dir, paths, limit, requested, putBase, hooks)
        : new Map<string, string>();
    let result!: T;
    try {
      result = await produce({
        dir,
        addExtension(k, v) {
          Object.defineProperty(extensions, k, { value: v, enumerable: true, configurable: true });
        },
      });
    } catch (error) {
      if (options.commitOnError !== true || paths) throw error;
      failure = { error };
    }
    let resultJson: string | undefined;
    if (key !== undefined && failure === undefined && result !== undefined) {
      const snapshot = snapshotResult(result);
      resultJson = snapshot.json;
      result = snapshot.copy as T;
    }
    cancelled(signal);
    // A lingering writer still holds the producer path; walk an unpredictable name.
    const walk = join(stage, "walk-" + randomUUID());
    identity(dir);
    renameSync(dir, walk);
    const committed = subdir(stage, "committed");
    const committedDir = identity(committed);
    const content = await ingest({
      config,
      hooks,
      base,
      repo,
      producer,
      stage: stageDir,
      walk,
      limit,
      approved,
      single: putBase !== undefined && paths?.length === 1 && named(putBase, paths[0]),
      sources,
      signal,
      counters,
    });
    const now = Date.now();
    const id = runId(host, now);
    const manifest: EvidenceManifestV2 = {
      version: 2,
      runId: id,
      originHostId: host,
      repo,
      ...metadata,
      producer,
      class: "durable",
      createdAt: new Date(now).toISOString(),
      retention: { policy: "default", maxBytesOverride: options.maxBytes ?? null },
      sensitivityOverride: { approved, reason: approved ? (approvalReason ?? null) : null },
      ...content,
      extensions,
    };
    const pin = requestedPin ? plan(requestedPin, host, now, id, metadata.actor) : null;
    const json = JSON.stringify(manifest);
    if (Buffer.byteLength(json) > MAX_MANIFEST_BYTES)
      refuse(
        "EVIDENCE_INVALID_INPUT",
        "Evidence manifest exceeds the record limit.",
        "Split the run into smaller file sets or reduce extension metadata.",
      );
    const fd = openSync(join(committed, "manifest.json"), "wx", 0o400);
    try {
      writeFileSync(fd, json);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    flush(committed);
    await hooks.checkpoint?.("manifest");
    cancelled(signal);
    writeRecord(
      join(stage, ".intent.json"),
      JSON.stringify({
        version: 1,
        runId: id,
        pin,
        changeRequest,
        receipt: key === undefined ? null : fingerprint(key),
      }),
      "create",
    );
    // A keyed failure is recorded too, so a retry replays it instead of
    // publishing a second diagnostic run.
    const failed = failure === undefined ? undefined : { message: describeError(failure.error) };
    planned = { runId: id, resultJson, pin, ...(failed === undefined ? {} : { failure: failed }) };
    reservation?.plan({ stage: stageName, ...planned });
    const record = summary(manifest);
    recorded = id;
    writeRecord(
      join(subdir(base, "status-deltas"), id + ".json"),
      JSON.stringify({ ...record, stage: stageName }),
      "create",
    );
    pointer(base, "by-day", day(id), id, { ...record, stage: stageName });
    await hooks.checkpoint?.("day");
    // Recheck the key right before the irreversible rename, so a recovered
    // reservation never publishes.
    reservation?.plan({ stage: stageName, ...planned });
    checkChain([stageDir, committedDir]);
    const runs = join(base, "runs");
    const directory = join(runs, id);
    renameSync(committed, directory);
    phase = "published";
    flush(runs);
    flush(incoming);
    await hooks.checkpoint?.("published");
    index(base, manifest, pin, false);
    await hooks.checkpoint?.("indexed");
    reservation?.complete({
      runId: id,
      resultJson,
      ...(failed === undefined ? {} : { failure: failed }),
    });
    phase = "done";
    if (pin?.expiresAt === null)
      warnings.push({
        code: "EVIDENCE_PIN_NO_EXPIRY",
        message: "Pin " + pin.pinId + " never expires. Unpin it once the evidence is obsolete.",
      });
    run = {
      runId: id,
      directory,
      manifest: JSON.parse(json) as EvidenceManifestV2,
      warnings,
      result,
    };
  } finally {
    quietly(() => recordCounters(base, counters));
    // Cleanup never masks the primary error. A published attempt keeps its
    // stage and pending receipt so a retry or reconcile can finish indexing.
    if (phase === "staging") {
      quietly(() => reservation?.abandon());
      // The run never published, so its own day pointer and delta go too.
      if (recorded !== undefined) {
        const id = recorded;
        quietly(() => {
          rmSync(join(base, "links", "by-day", day(id), id + ".json"), { force: true });
          removeDelta(base, id);
        });
      }
      quietly(() => discard(stage));
    } else if (phase === "published" && reservation?.lost() !== true)
      quietly(() => {
        if (planned === undefined) reservation?.abandon();
        else
          reservation?.complete({
            runId: planned.runId,
            resultJson: planned.resultJson,
            ...(planned.failure === undefined ? {} : { failure: planned.failure }),
            unfinished: { stage: stageName, pin: planned.pin },
          });
      });
  }
  try {
    discard(stage);
  } catch (error) {
    warnings.push({
      code: "EVIDENCE_IO",
      message: "Stage " + stageName + " remains for reconcile: " + (error as Error).message,
    });
  }
  warnings.push(...(await settle(base, repo, config)));
  if (failure) {
    const error = failure.error instanceof Error ? failure.error : new Error(String(failure.error));
    try {
      Object.assign(error, { runId: run.runId });
    } catch {
      throw Object.assign(producerFailed(run.runId, { message: describeError(failure.error) }), {
        cause: failure.error,
      });
    }
    throw error;
  }
  return run;
}
