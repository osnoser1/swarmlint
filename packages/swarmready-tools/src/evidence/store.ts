import { randomUUID } from "node:crypto";
import {
  closeSync,
  openSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";

import {
  atomicWrite,
  fingerprint,
  hostId,
  pinId,
  readOptional,
  ToolError,
  requirePlatform,
  runId,
} from "../shared/index.ts";
import { importFiles, ingest, type Hooks } from "./ingest.ts";
import { checkDir, context, flush, preflight, refuse, storeRoot, subdir } from "./layout.ts";
import { reserve, processToken } from "./reservation.ts";
import type {
  DurableRunOptions,
  EvidenceManifestV2,
  EvidenceStore,
  Producer,
  PutOptions,
  StoreConfig,
} from "./types.ts";

function index(
  base: string,
  m: EvidenceManifestV2,
  pin: DurableRunOptions["pin"],
  dayOnly: boolean,
) {
  const {
    runId,
    producer,
    createdAt,
    actor: { agentRunId },
    source,
  } = m;
  const pointer = JSON.stringify({
    version: 1,
    runId,
    producer,
    agentRunId,
    createdAt,
    fileCount: m.summary.fileCount,
    logicalBytes: m.summary.logicalBytes,
  });
  function link(kind: string, key: string) {
    atomicWrite(join(subdir(base, "links", kind, key), runId + ".json"), pointer);
  }
  if (dayOnly) {
    link("by-day", createdAt.slice(0, 10));
    return;
  }
  link("producer", producer);

  if (agentRunId !== undefined) link("agent", fingerprint(agentRunId));
  if (source.branch !== null) link("branch", fingerprint(source.branch));
  if (source.worktree !== null) {
    const hash = fingerprint(source.worktree);
    link("worktree", hash);
    atomicWrite(
      join(base, "links/worktree", hash, ".worktree.json"),
      JSON.stringify({ version: 1, path: source.worktree, goneObservedAt: null }),
      "create",
    );
  }
  if (source.headSha !== null) link("commit", source.headSha);
  if (source.initialChangeRequest !== null)
    link("change-request", encodeURIComponent(source.initialChangeRequest));
  if (pin) {
    const id = pinId(m.originHostId);
    const expiresAt =
      pin.days === null
        ? null
        : new Date(Date.parse(createdAt) + (pin.days ?? 180) * 86400000).toISOString();
    const pinPath = join(subdir(base, "pins"), id + ".json");
    atomicWrite(
      pinPath,
      JSON.stringify({
        version: 1,
        pinId: id,
        runIds: [runId],
        ref: pin.ref,
        reason: pin.reason,
        createdBy: m.actor,
        createdAt,
        expiresAt,
      }),
    );
    if (readOptional(join(base, "runs", runId, "manifest.json")) === undefined) {
      rmSync(pinPath, { force: true });
      throw new ToolError(
        "EVIDENCE_RUN_NOT_FOUND",
        "Run removed during pin.",
        "Retry with a live run.",
      );
    }
  }
}

function validate(config: StoreConfig, options: PutOptions, paths: string[] | undefined) {
  const { producer, pin, pr, changeRequest } = options;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(producer) || producer.length > 255)
    refuse("Invalid producer.", "Use a lowercase kebab-case producer.");
  if (pr !== undefined && (!Number.isSafeInteger(pr) || pr <= 0 || changeRequest !== undefined))
    refuse("Invalid PR alias.", "Supply one positive pr or a changeRequest.");
  if (
    changeRequest !== undefined &&
    (!/^[a-z][a-z0-9]*-[A-Za-z0-9._~-]+$/u.test(changeRequest) ||
      encodeURIComponent(changeRequest).length > 255)
  )
    refuse("Invalid change request.", "Use a short identifier such as pr-12.");
  if (
    pin &&
    (!pin.ref.trim() ||
      !pin.reason.trim() ||
      (pin.days != null &&
        (!Number.isSafeInteger(pin.days) || pin.days <= 0 || pin.days > 99000000)))
  )
    refuse("Invalid pin.", "Supply ref, reason and positive whole days or null.");
  const ceiling = config.quotas?.maxRunCeilingBytes ?? 1073741824;
  const limit = options.maxBytes ?? config.quotas?.maxRunBytes ?? 134217728;
  if (
    !Number.isSafeInteger(limit) ||
    !Number.isSafeInteger(ceiling) ||
    limit < 0 ||
    limit > ceiling
  )
    refuse("Invalid run limit.", "Set maxBytes to nonnegative integer bytes within the ceiling.");
  if (paths?.length === 0) refuse("No input files.", "Supply at least one regular file.");
  const approved = paths !== undefined && options.approveSensitive === true;
  if (
    approved &&
    (paths.length !== 1 ||
      !lstatSync(resolve(options.baseDir ?? process.cwd(), paths[0] ?? "")).isFile() ||
      !(options.approvalReason ?? "").trim())
  )
    refuse(
      "Invalid sensitivity approval.",
      "Supply one explicit file and a nonempty approvalReason.",
    );
  return { limit, approved };
}

function hasPolicy(config: Partial<StoreConfig> | undefined) {
  return config?.policy != null;
}

export function makeStore(config: StoreConfig, hooks: Hooks = {}): EvidenceStore {
  requirePlatform();
  if (!hasPolicy(config))
    refuse("Missing sensitivity policy.", "Supply a SensitivityPolicy to createEvidenceStore.");
  const root = storeRoot(config);
  const diagnostics = { invalid_blob_repairs_total: 0, agent_evidence_emlink_fallback_total: 0 };

  const state = { root, config: { ...config }, hooks, diagnostics };
  return {
    diagnostics,
    withDurableRun: (options, produce) => write(state, options, produce),
    putFiles: async (options, paths) => {
      const { runId, directory, manifest } = await write(
        state,
        options,
        async () => undefined,
        paths,
      );
      return { runId, directory, manifest };
    },
  };
}
async function write<T>(
  state: {
    root: string;
    config: StoreConfig;
    hooks: Hooks;
    diagnostics: EvidenceStore["diagnostics"];
  },
  options: PutOptions,
  produce: Producer<T>,
  paths?: string[],
) {
  const { root, config, hooks, diagnostics } = state;
  const { limit, approved } = validate(config, options, paths);
  const { idempotencyKey: key, signal, producer } = options;
  signal?.throwIfAborted();
  checkDir(root);
  const metadata = context(options, config, root);
  const base = subdir(root, "v2", ...metadata.repo.split("/"));
  atomicWrite(
    join(base, ".repo.json"),
    JSON.stringify({ version: 1, repo: metadata.repo }),
    "create",
  );
  const receipts = subdir(base, "idempotency");
  const request = fingerprint(
    JSON.stringify([
      paths === undefined ? "run" : "put",
      metadata.repo,
      metadata.source,
      metadata.actor,
      producer,
      options.pin,
      options.maxBytes,
      options.commitOnError,
      options.extensions,
      approved,
      options.approvalReason,
      options.baseDir,
      paths,
    ]),
  );
  const owner = {
    version: 1,
    pid: process.pid,
    processToken: processToken(process.pid),
    startedAt: new Date().toISOString(),
    producer,
    agentRunId: metadata.actor.agentRunId,
  };
  const reservation =
    key === undefined ? undefined : await reserve(root, base, receipts, key, request, owner);
  if (reservation?.replay) return { ...reservation.replay, result: reservation.replay.result as T };
  let published = false;
  try {
    hooks.checkpoint?.("receipt");
    preflight(base, config, limit, hooks.device);
    const host = hostId(root);
    hooks.checkpoint?.("preflight");
    const incoming = join(base, "incoming");
    const stage = join(incoming, "stage-" + randomUUID());
    mkdirSync(stage, { mode: 0o700 });
    try {
      const dir = subdir(stage, "files");
      atomicWrite(join(stage, ".owner.json"), JSON.stringify(owner));
      hooks.checkpoint?.("stage");
      const extensions = { ...options.extensions };
      const sources = paths
        ? importFiles(dir, paths, limit, options.baseDir)
        : new Map<string, string>();
      let failure: { error: unknown } | undefined;
      let result!: T;
      try {
        result = await produce({
          dir,
          addExtension(k, v) {
            Object.defineProperty(extensions, k, {
              value: v,
              enumerable: true,
              configurable: true,
            });
          },
        });
      } catch (error) {
        if (options.commitOnError !== true || paths) throw error;
        failure = { error };
      }
      signal?.throwIfAborted();
      const committed = subdir(stage, "committed");
      const content = await ingest({
        root,
        base,
        stage,
        limit,
        approved,
        config,
        hooks,
        diagnostics,
        sources,
        signal,
      });
      const now = Date.now();
      const id = runId(host, now);
      const manifest: EvidenceManifestV2 = {
        version: 2,
        runId: id,
        originHostId: host,
        ...metadata,
        producer,
        class: "durable",
        createdAt: new Date(now).toISOString(),
        retention: { policy: "default", maxBytesOverride: options.maxBytes ?? null },
        sensitivityOverride: {
          approved,
          reason: approved ? (options.approvalReason ?? null) : null,
        },
        ...content,
        extensions,
      };
      const json = JSON.stringify(manifest);
      const fd = openSync(join(committed, "manifest.json"), "wx", 0o400);
      try {
        writeFileSync(fd, json);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      flush(committed);
      hooks.checkpoint?.("manifest");
      signal?.throwIfAborted();
      const runs = join(base, "runs");
      const directory = join(runs, id);
      if (!failure) reservation?.prepare({ runId: id, result });
      index(base, manifest, undefined, true);
      hooks.checkpoint?.("day");
      renameSync(committed, directory);
      published = true;
      flush(runs);
      flush(incoming);
      hooks.checkpoint?.("published");
      rmSync(stage, { recursive: true, force: true });
      index(base, manifest, options.pin, false);
      hooks.checkpoint?.("indexed");
      if (failure) {
        reservation?.abandon();
        throw Object.assign(
          failure.error instanceof Error ? failure.error : new Error(String(failure.error)),
          { runId: id },
        );
      }

      return { result, runId: id, directory, manifest: JSON.parse(json) as EvidenceManifestV2 };
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    if (!published) reservation?.abandon();
    else reservation?.finish();
  }
}
