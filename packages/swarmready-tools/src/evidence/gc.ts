import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { isTimestamp, writeRecord } from "../shared/index.ts";
import { addUsage, save, snapshot } from "./accounting.ts";
import { markPruned, recordImport } from "./import-index.ts";
import { discard, flush, present, subdir } from "./layout.ts";
import { SHA } from "./payload.ts";
import { invalidRecord, record } from "./records.ts";
import { RUN_ID } from "./reservation.ts";
import { links, list, pins, stamp } from "./retention.ts";
import type { EvidenceManifestV2, PruneReport, ReconcileReport } from "./types.ts";

type Stamp = ReturnType<typeof stamp>;
type Pointer = { path: string; stamp: Stamp; data: Record<string, unknown> };
type Entry = {
  id: string;
  source: string;
  trash: string;
  stamp: Stamp;
  phase: "prepared" | "moved" | "delete-pointers" | "unlink";
} & (
  | { kind: "blob"; digest: string }
  | {
      kind: "run";
      runId: string;
      producer: string;
      logicalBytes: number;
      pointers: Pointer[];
      observed: string;
      reason: string;
      blobs: { digest: string; stamp: Stamp }[];
      /** An imported run's source digest, and the time prune records for it. */
      sourceDigest?: string;
      prunedAt?: string;
    }
);
type RunEntry = Extract<Entry, { kind: "run" }>;
export function shard(base: string, digest: string): string {
  if (!/^[a-f0-9]{64}$/u.test(digest)) invalidRecord(base);
  const dir = join(base, "blobs/sha256", digest.slice(0, 2));
  if (present(dir) && !lstatSync(dir).isDirectory()) invalidRecord(dir);
  return join(dir, digest);
}
export function protections(base: string, id: string): string {
  return JSON.stringify([
    pins(base)
      .filter((p) => p.pin.runIds.includes(id))
      .map((p) => p.stamp),
    links(base, id).map((l) => [l.cr, l.stamp]),
  ]);
}

function pointers(base: string, id: string) {
  const result: Pointer[] = [];
  const root = join(base, "links");
  for (const kind of list(root))
    for (const key of list(join(root, kind))) {
      const dir = join(root, kind, key);
      if (!lstatSync(dir).isDirectory()) invalidRecord(dir);
      const path = join(dir, id + ".json");
      const data = record(path);
      if (data) {
        if (data.runId !== id) invalidRecord(path);
        result.push({ path, data, stamp: stamp(path) });
      }
    }
  return result;
}

function same(path: string, s: Stamp, partial = false) {
  const current = stamp(path);
  return (
    current.dev === s.dev &&
    current.ino === s.ino &&
    (partial || (current.size === s.size && current.mtime_ns === s.mtime_ns))
  );
}

export function collector(
  base: string,
  report: PruneReport & ReconcileReport,
  checkpoint?: (step: string) => void | Promise<void>,
  now = Date.now(),
): {
  recover: () => number;
  remove: (m: EvidenceManifestV2, observed: string, reason: string) => Promise<void>;
  blob: (digest: string) => void;
} {
  const journal = join(base, "gc.pending.json");
  const trash = join(base, "trash");
  function persist(entry: Entry) {
    writeRecord(journal, JSON.stringify({ version: 1, entries: [entry] }));
  }
  function clear() {
    rmSync(journal);
    flush(base);
  }
  function move(e: Entry) {
    persist(e);
    if (!same(e.source, e.stamp)) invalidRecord(e.source);
    renameSync(e.source, e.trash);
    flush(dirname(e.source));
    flush(trash);
    e.phase = "moved";
    persist(e);
  }
  const estimated = new Map<string, number>();
  function blob(digest: string, known?: Stamp) {
    const path = shard(base, digest);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (
      info?.isFile() !== true ||
      info.nlink !== 1 ||
      (known ? !same(path, known) : Date.now() - info.ctimeMs < 600000)
    )
      return;
    if (report.applied) {
      const id = randomUUID();
      const e: Entry = {
        id,
        kind: "blob",
        digest,
        phase: "prepared",
        source: path,
        trash: join(trash, id),
        stamp: stamp(path),
      };
      move(e);
      if (!finishBlob(e)) return;
    }
    report.removedBlobs++;
    report.reclaimedPhysicalBytes += info.blocks * 512;
    if (report.applied) {
      const status = snapshot(base, report.repo);
      status.physicalBytes = Math.max(0, (status.physicalBytes ?? 0) - info.blocks * 512);
      save(base, status);
    }
  }
  function finishBlob(e: Entry) {
    if (!same(e.trash, e.stamp)) invalidRecord(e.trash);
    const remove = lstatSync(e.trash).nlink === 1;
    if (!remove && !present(e.source)) linkSync(e.trash, e.source);
    e.phase = "unlink";
    persist(e);
    rmSync(e.trash);
    flush(trash);
    clear();
    return remove;
  }
  function finishRun(e: RunEntry) {
    if (present(e.source)) invalidRecord(e.source);
    if (present(e.trash)) {
      if (!same(e.trash, e.stamp, true)) invalidRecord(e.trash);
      discard(e.trash);
      flush(trash);
    }
    const s = snapshot(base, report.repo);
    if (s.deleted !== e.id) {
      if (s.logicalBytes < e.logicalBytes || s.runs < 1) invalidRecord(journal);
      addUsage(s, e.runId, { producer: e.producer, logicalBytes: e.logicalBytes }, -1);
      s.evictions ??= {};
      s.evictions[e.reason] = (s.evictions[e.reason] ?? 0) + 1;
      s.deleted = e.id;
      save(base, s);
    }
    if (e.sourceDigest !== undefined && e.prunedAt !== undefined)
      markPruned(base, e.sourceDigest, e.runId, e.prunedAt);
    clear();
    report.removedRuns++;
    report.reclaimedLogicalBytes += e.logicalBytes;
    for (const b of e.blobs) blob(b.digest, b.stamp);
  }
  function restore(e: RunEntry) {
    if (!same(e.trash, e.stamp) || present(e.source)) invalidRecord(journal);
    for (const p of e.pointers) {
      const rel = p.path.slice(join(base, "links").length + 1).split("/");
      if (
        rel.length !== 3 ||
        rel[2] !== e.runId + ".json" ||
        p.data.runId !== e.runId ||
        p.path !== join(subdir(base, "links", ...rel.slice(0, 2)), rel[2])
      )
        invalidRecord(journal);
      writeRecord(p.path, JSON.stringify(p.data), "create");
    }
    renameSync(e.trash, e.source);
    flush(dirname(e.source));
    flush(trash);
    clear();
  }
  function recover() {
    const data = record(journal);
    if (!data) return 0;
    const entries = data.entries as Entry[] | undefined;
    const e = entries?.[0];
    if (
      !Array.isArray(entries) ||
      entries.length !== 1 ||
      !e ||
      !["prepared", "moved", "delete-pointers", "unlink"].includes(e.phase) ||
      !/^[-a-f0-9]{36}$/u.test(e.id) ||
      e.trash !== join(trash, e.id)
    )
      invalidRecord(journal);
    if (e.phase === "prepared" && !present(e.trash)) {
      clear();
      return 1;
    }
    if (e.kind === "run") {
      if (
        !RUN_ID.test(e.runId) ||
        e.source !== join(base, "runs", e.runId) ||
        !Number.isSafeInteger(e.logicalBytes) ||
        e.logicalBytes < 0 ||
        !Array.isArray(e.pointers) ||
        !Array.isArray(e.blobs) ||
        (e.sourceDigest !== undefined && (!SHA.test(e.sourceDigest) || !isTimestamp(e.prunedAt)))
      )
        invalidRecord(journal);
    } else if (String(e.kind) !== "blob" || e.source !== shard(base, e.digest))
      invalidRecord(journal);
    if (!present(e.trash)) {
      if (e.phase === "unlink") {
        if (e.kind === "run") finishRun(e);
        else clear();
      } else if (present(e.source) && same(e.source, e.stamp)) clear();
      else invalidRecord(journal);
    } else if (e.kind === "blob") finishBlob(e);
    else if (e.phase === "unlink") finishRun(e);
    else restore(e);
    return 1;
  }
  async function remove(m: EvidenceManifestV2, observed: string, reason: string) {
    const {
      runId,
      producer,
      summary: { logicalBytes },
    } = m;
    if (!report.applied) {
      report.removedRuns++;
      report.reclaimedLogicalBytes += logicalBytes;
      for (const file of m.files) {
        if (!file.bytes) continue;
        const path = shard(base, file.sha256);
        if (!present(path)) continue;
        const info = lstatSync(path, { bigint: true });
        const payload = lstatSync(join(base, "runs", runId, "files", file.path), { bigint: true });
        if (info.ino !== payload.ino) continue;
        const n = (estimated.get(path) ?? 0) + 1;
        estimated.set(path, n);
        if (BigInt(n + 1) === info.nlink) {
          report.removedBlobs++;
          report.reclaimedPhysicalBytes += Number(info.blocks) * 512;
        }
      }
      return;
    }
    if (present(join(base, "status-deltas", runId + ".json"))) invalidRecord(runId);
    const source = join(base, "runs", runId);
    const id = randomUUID();
    const blobs = [];
    for (const digest of new Set(m.files.filter((f) => f.bytes > 0).map((f) => f.sha256))) {
      const path = shard(base, digest);
      if (present(path)) blobs.push({ digest, stamp: stamp(path) });
    }
    const e: RunEntry = {
      kind: "run",
      id,
      runId,
      source,
      trash: join(trash, id),
      stamp: stamp(source),
      producer,
      logicalBytes,
      observed,
      pointers: pointers(base, runId),
      phase: "prepared",
      reason,
      blobs,
    };
    const digest = m.import?.sourceDigest;
    if (digest !== undefined && SHA.test(digest)) {
      // The record must exist before its run leaves, so the import is never repeated.
      recordImport(base, m);
      e.sourceDigest = digest;
      e.prunedAt = new Date(now).toISOString();
    }
    move(e);
    await checkpoint?.("gc-moved");
    try {
      if (!same(e.trash, e.stamp) || protections(base, runId) !== observed) {
        restore(e);
        return;
      }
    } catch (error) {
      if (present(e.trash)) restore(e);
      throw error;
    }
    e.phase = "delete-pointers";
    persist(e);
    for (const p of e.pointers) {
      if (!same(p.path, p.stamp)) {
        restore(e);
        return;
      }
      rmSync(p.path);
      flush(dirname(p.path));
    }
    e.phase = "unlink";
    persist(e);
    await checkpoint?.("gc-unlink");
    finishRun(e);
  }
  return { recover, remove, blob };
}
