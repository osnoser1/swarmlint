import { rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  currentOwner,
  fingerprint,
  hostId,
  gitContext,
  ownerAlive,
  parseOwner,
  ToolError,
  isTimestamp,
  reserveReceipt,
  writeRecord,
} from "../shared/index.ts";
import { flush, resolveActor, present, refuse, subdir, type Binding } from "./layout.ts";
import { changeRequestId, PIN_ID, plan, summary, usage, validPin } from "./links.ts";
import { manifest } from "./payload.ts";
import {
  canonicalPath,
  directory,
  entries,
  newest,
  pins,
  readPointer,
  requireRun,
  select,
} from "./query.ts";
import { invalidRecord, record } from "./records.ts";
import { locked, RUN_ID } from "./reservation.ts";
import type {
  ChangeRequestState,
  PinRecord,
  UnpinResult,
  LinkResult,
  EvidenceManifestV2,
  LinkOptions,
  PinOptions,
  Retention,
  StoreConfig,
} from "./types.ts";

export interface Context extends Binding {
  base: string;
  root: string;
  config: StoreConfig;
}

async function reserve(ctx: Context, key: string | undefined, command: string, inputs: unknown[]) {
  if (key === undefined) return undefined;
  return reserveReceipt(
    subdir(ctx.base, "idempotency"),
    key,
    { command, fingerprint: fingerprint(JSON.stringify([command, ctx.repo, ...inputs])) },
    { lock: (work) => locked(ctx.base, work) },
  );
}
function remove(path: string) {
  rmSync(path, { force: true });
  flush(dirname(path));
}
function ids(values: string[]) {
  if (!Array.isArray(values) || values.some((id) => typeof id !== "string" || !RUN_ID.test(id)))
    usage("Invalid run IDs.", "Pass IDs from swarmready evidence list.");
  return newest([...new Set(values)]);
}
export async function pin(ctx: Context, o: PinOptions): Promise<PinRecord> {
  const runIds = ids(o.runIds);
  const days = o.days === undefined ? (ctx.config.retention?.defaultPinDays ?? 180) : o.days;
  if (
    !runIds.length ||
    (days !== null && (!Number.isSafeInteger(days) || days < 1 || days > 2000000))
  )
    usage("Invalid pin.", "Supply run IDs and 1 to 2000000 days or null.");
  const p = plan(
    { ref: o.ref, reason: o.reason, days },
    hostId(ctx.root),
    Date.now(),
    runIds,
    resolveActor(ctx.config, { agentRunId: o.createdBy }),
  );
  if (!validPin(p))
    usage("Invalid pin metadata.", "Supply nonempty ref, reason and creator when given.");
  const r = await reserve(ctx, o.idempotencyKey, "pin", [
    runIds,
    p.ref,
    p.reason,
    p.createdBy,
    days,
  ]);
  if (r?.replay === true) {
    if (!validPin(r.data) || JSON.stringify(r.data.runIds) !== JSON.stringify(runIds))
      invalidRecord("pin receipt");
    for (const id of runIds) requireRun(ctx.base, id);
    return r.data;
  }
  let installed = false;
  try {
    if (r) r.plan(p);
    const path = join(subdir(ctx.base, "pins"), p.pinId + ".json");
    installed = writeRecord(path, JSON.stringify(p), "create");
    if (!installed) invalidRecord(path);
    try {
      for (const id of runIds) requireRun(ctx.base, id);
    } catch (error) {
      remove(path);
      installed = false;
      throw error;
    }
    if (r) r.complete(p);
    return p;
  } finally {
    if (!installed && r) r.abandon();
  }
}
export async function unpin(ctx: Context, pinId: string, key?: string): Promise<UnpinResult> {
  if (!PIN_ID.test(pinId)) usage("Invalid pin ID.", "Use the pinId returned by pin.");
  const r = await reserve(ctx, key, "unpin", [pinId]);
  const result = { pinId };
  if (r?.replay === true) {
    if ((r.data as { pinId?: unknown } | null)?.pinId !== pinId) invalidRecord("unpin receipt");
    return result;
  }
  let removed = false;
  try {
    const path = join(subdir(ctx.base, "pins"), pinId + ".json");
    const p = record(path);
    if (!p)
      refuse(
        "EVIDENCE_PIN_NOT_FOUND",
        "Pin " + pinId + " is absent.",
        "Use an active pin ID returned by verifyRef.",
      );
    if (!validPin(p) || p.pinId !== pinId) invalidRecord(path);
    if (r) r.plan(result);
    try {
      unlinkSync(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    removed = true;
    flush(dirname(path));
    if (r) r.complete(result);
    return result;
  } finally {
    if (!removed && r) r.abandon();
  }
}
type Cache = ChangeRequestState & { checkedAt: string };
function cache(path: string) {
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
function setState(path: string, state: Cache["state"]) {
  const previous = cache(path);
  const now = new Date().toISOString();
  writeRecord(
    path,
    JSON.stringify(
      Object.assign({}, previous, {
        version: 1,
        state,
        checkedAt: now,
        updatedAt: state === "open" ? now : undefined,
        mergedAt: state === "merged" ? (previous?.mergedAt ?? now) : undefined,
        closedAt: state === "closed" ? (previous?.closedAt ?? now) : undefined,
      }),
    ),
  );
}

// Only contention with an abandoned claim needs the maintenance lock.
// Receipt recovery already holds it.
class AbandonedClaim extends Error {}
export async function retryAbandoned(
  base: string,
  work: (underLock: boolean) => void,
): Promise<void> {
  try {
    work(false);
  } catch (e) {
    if (!(e instanceof AbandonedClaim)) throw e;
    await locked(base, () => work(true));
  }
}
export function installLink(
  base: string,
  cr: string,
  m: EvidenceManifestV2,
  linkedAt: string,
  intents: string[],
  created: string[],
  underLock: boolean,
  onClaim?: () => void,
): void {
  const id = m.runId;
  const intent = join(
    subdir(base, "link-intents"),
    fingerprint(JSON.stringify([cr, id])) + ".json",
  );
  const path = join(subdir(base, "links", "change-request", cr), id + ".json");
  // Claim the pair before deciding whether rollback may remove this pointer.
  const claim = {
    version: 1,
    owner: currentOwner(),
    changeRequest: cr,
    runId: id,
    creates: false,
    linkedAt,
  };
  while (!writeRecord(intent, JSON.stringify(claim), "create")) {
    const old = record(intent);
    if (!old) continue;
    const owner = parseOwner(old.owner);
    if (!owner || old.changeRequest !== cr || old.runId !== id || typeof old.creates !== "boolean")
      invalidRecord(intent);
    if (ownerAlive(owner))
      refuse(
        "EVIDENCE_IN_PROGRESS",
        "Pending link for " + id + " owned by PID " + owner.pid + ".",
        "Retry the same link after the current writer finishes.",
      );
    if (!underLock) throw new AbandonedClaim();
    claim.creates = old.creates || !present(path);
    writeRecord(intent, JSON.stringify(claim));
    break;
  }
  intents.push(intent);
  onClaim?.();
  if (!present(path)) {
    claim.creates = true;
    writeRecord(intent, JSON.stringify(claim));
    if (!writeRecord(path, JSON.stringify({ ...summary(m), linkedAt }), "create"))
      invalidRecord(path);
    created.push(path);
  } else if (!readPointer(path, id, true)) invalidRecord(path);
}

export function checkout(path: string): ReturnType<typeof gitContext> {
  try {
    return gitContext(path);
  } catch {
    return usage(
      "Cannot resolve Git checkout at " + path + ".",
      "Run inside a checkout or specify a branch name or run IDs.",
    );
  }
}
export async function link(ctx: Context, o: LinkOptions): Promise<LinkResult> {
  const { base, repo } = ctx;
  const cr = changeRequestId(o);
  const { state, branch } = o;
  if (cr === null || (state !== undefined && !["open", "merged", "closed"].includes(state)))
    usage(
      "Invalid change request.",
      "Pass a change request and optional open, merged or closed state.",
    );
  const explicit = ids(o.runIds ?? []);
  const tree =
    o.worktree === undefined
      ? branch === undefined && !explicit.length
        ? (ctx.worktree ?? canonicalPath(checkout(".").topLevel))
        : undefined
      : canonicalPath(o.worktree);
  const r = await reserve(ctx, o.idempotencyKey, "link", [cr, state, branch, tree, explicit]);
  if (r?.replay === true) {
    const linked = (r.data as { linkedRunIds?: unknown } | null)?.linkedRunIds;
    if (!Array.isArray(linked) || linked.some((id) => typeof id !== "string" || !RUN_ID.test(id)))
      invalidRecord("link receipt");
    for (const id of linked as string[]) requireRun(base, id);
    return { linkedRunIds: linked as string[] };
  }
  const created: string[] = [];
  const intents: string[] = [];
  let applied = false;
  try {
    const linkedRunIds = ids([
      ...explicit,
      ...(branch === undefined ? [] : select(base, { branch }).map((p) => p.runId)),
      ...(tree === undefined ? [] : select(base, { worktree: tree }).map((p) => p.runId)),
    ]);
    const result = { linkedRunIds };
    const linkedAt = new Date().toISOString();
    if (r) r.plan({ ...result, changeRequest: cr, state, linkedAt });
    for (const id of linkedRunIds)
      await retryAbandoned(base, (held) =>
        installLink(base, cr, manifest(base, repo, id), linkedAt, intents, created, held),
      );
    for (const id of linkedRunIds) requireRun(base, id);
    if (state)
      await locked(base, () =>
        setState(join(subdir(base, "links", "change-request", cr), ".cr-state.json"), state),
      );
    applied = true;
    if (r) r.complete(result);
    return result;
  } finally {
    if (!applied) {
      for (const path of created) remove(path);
      if (r) r.abandon();
    }
    for (const path of intents) remove(path);
  }
}

export function retention(ctx: Context, m: EvidenceManifestV2): Retention {
  const { base, config } = ctx;
  const ttl = config.retention;
  const protection = { unreadable: false };
  function unreadable(e: unknown) {
    if (!(e instanceof ToolError && e.code === "EVIDENCE_IO")) throw e;
    protection.unreadable = true;
  }
  const active = pins(base, unreadable)
    .sort((a, b) => (a.pinId < b.pinId ? -1 : 1))
    .filter((p) => p.runIds.includes(m.runId))
    .map(({ pinId, expiresAt }) => ({ pinId, expiresAt }));
  const created = Date.parse(m.createdAt);
  let until = 0;
  let changeRequest: Retention["changeRequest"] = null;
  const day = 86400000;
  for (const cr of entries(directory(base, "links", "change-request")).sort()) {
    const dir = directory(base, "links", "change-request", cr);
    if (dir === undefined) continue;
    let c;
    try {
      c = cache(join(dir, ".cr-state.json"));
    } catch (e) {
      unreadable(e);
    }
    if (!readPointer(join(dir, m.runId + ".json"), m.runId, true)) continue;
    const state = c?.state ?? "unknown";
    const days =
      state === "merged"
        ? (ttl?.mergedDays ?? 30)
        : state === "closed"
          ? (ttl?.closedDays ?? 14)
          : (ttl?.openInactiveDays ?? 21);
    const time =
      state === "merged"
        ? (c?.mergedAt ?? c?.checkedAt)
        : state === "closed"
          ? (c?.closedAt ?? c?.checkedAt)
          : c?.updatedAt;
    const expiry = Math.max(created, time !== undefined ? Date.parse(time) : created) + days * day;
    if (expiry > until) {
      until = expiry;
      changeRequest = state;
    }
  }
  if (changeRequest === null) {
    until = created + (ttl?.unlinkedDays ?? 14) * day;
    const tree = m.source.worktree;
    if (tree !== null) {
      let gone = Date.now();
      const dir = directory(base, "links", "worktree", fingerprint(tree));
      if (dir !== undefined && !present(tree)) {
        const path = join(dir, ".worktree.json");
        try {
          const meta = record(path);
          if (meta) {
            if (
              meta.path !== tree ||
              (meta.goneObservedAt !== null && !isTimestamp(meta.goneObservedAt))
            )
              invalidRecord(path);
            if (meta.goneObservedAt !== null) gone = Date.parse(meta.goneObservedAt);
          }
        } catch (e) {
          unreadable(e);
        }
      }
      until = Math.max(until, gone + (ttl?.minWorktreeGoneDays ?? 7) * day);
    }
  }
  for (const p of active) {
    if (p.expiresAt === null) return { pins: active, changeRequest, earliestPruneAt: null };
    until = Math.max(until, Date.parse(p.expiresAt));
  }
  return {
    pins: active,
    changeRequest,
    earliestPruneAt: protection.unreadable ? null : new Date(until).toISOString(),
  };
}
