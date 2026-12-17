import { lstatSync, readdirSync, statfsSync } from "node:fs";
import { join } from "node:path";

import { fingerprint, writeRecord } from "../shared/index.ts";
import { deltaAt, fold, quantity, readSnapshot, threshold } from "./accounting.ts";
import { checkDir } from "./layout.ts";
import { day } from "./links.ts";
import type { Context } from "./protection.ts";
import { directory, entries, live, pins, select, readPointer } from "./query.ts";
import { invalidRecord, record } from "./records.ts";
import { locked } from "./reservation.ts";
import type { HostSizeReport, SizeOptions, StoreConfig, StoreSizeReport } from "./types.ts";

function high(root: string, config: StoreConfig, physical: number) {
  const { blocks, bsize, bavail } = statfsSync(root);
  const gb = 1e9;
  const host =
    config.quotas?.hostHighBytes ??
    Math.min(
      25,
      Math.max(4, Math.round((blocks * bsize * 0.015) / gb)),
      Math.max(4, Math.round(((bavail * bsize + physical) * 0.25) / gb)),
    ) * gb;
  return {
    host,
    repo:
      config.quotas?.repoHighBytes ?? Math.min(10, Math.max(2, Math.round((host * 0.4) / gb))) * gb,
  };
}
function refresh(ctx: Context, path: string) {
  const { base, repo, config } = ctx;
  const end = Date.now() + 10000;
  fold(base, repo, threshold(config));
  const current = readSnapshot(path, repo);
  if (!current) return;
  const seen = new Set<string>();
  let physicalBytes = 0,
    incomingBytes = 0,
    pinnedBytes = 0;
  function visit(dir: string, incoming: boolean) {
    for (const name of readdirSync(dir)) {
      if (Date.now() >= end) return;
      const item = join(dir, name);
      const s = lstatSync(item, { throwIfNoEntry: false, bigint: true });
      if (!s) continue;
      if (s.isDirectory()) visit(item, incoming || item === join(base, "incoming"));
      if (!s.isFile()) continue;
      const key = String(s.dev) + "/" + String(s.ino);
      if (seen.has(key)) continue;
      seen.add(key);
      physicalBytes += Number(s.blocks) * 512;
      if (incoming) incomingBytes += Number(s.blocks) * 512;
    }
  }
  visit(base, false);
  if (Date.now() >= end) return;
  const active = new Set(pins(base).flatMap((p) => p.runIds));
  for (const id of active) {
    if (Date.now() >= end) return;
    if (!live(base, id)) continue;
    const bucket = directory(base, "links", "by-day", day(id));
    if (bucket === undefined) invalidRecord(id);
    const pointer = readPointer(join(bucket, id + ".json"), id);
    if (!pointer) invalidRecord(id);
    pinnedBytes += pointer.logicalBytes;
  }
  if (Date.now() < end)
    writeRecord(path, JSON.stringify({ ...current, physicalBytes, incomingBytes, pinnedBytes }));
}

export async function size(ctx: Context, o: SizeOptions = {}): Promise<StoreSizeReport> {
  const { base, repo, root, config } = ctx;
  const path = join(base, "status.json");
  if (o.refresh === true) await locked(base, () => refresh(ctx, path));
  for (let retry = 0; retry < 8; retry++) {
    const s = readSnapshot(path, repo);
    const signature = fingerprint(JSON.stringify(s ?? null));
    const byProducer: NonNullable<StoreSizeReport["byProducer"]> = Object.create(
      null,
    ) as NonNullable<StoreSizeReport["byProducer"]>;
    const byAgent: NonNullable<StoreSizeReport["byAgent"]> = Object.create(null) as NonNullable<
      StoreSizeReport["byAgent"]
    >;
    const filtered = o.since !== undefined;
    let runs = filtered ? 0 : (s?.runs ?? 0),
      logicalBytes = filtered ? 0 : (s?.logicalBytes ?? 0),
      asOf = filtered ? null : (s?.asOf ?? null);
    if (!filtered)
      for (const [producer, data] of Object.entries(s?.byProducer ?? {})) {
        const count = (data as { evictions?: number }).evictions ?? 0;
        if (!quantity(count)) invalidRecord(path);
        byProducer[producer] = { ...data, evictions: count };
      }
    function add(id: string, producer: string, bytes: number) {
      runs++;
      logicalBytes += bytes;
      if (asOf === null || id > asOf) asOf = id;
      const data = (byProducer[producer] ??= { runs: 0, logicalBytes: 0, evictions: 0 });
      data.runs++;
      data.logicalBytes += bytes;
    }
    if (!filtered) {
      const folded = new Set(s?.folded);
      for (const name of entries(directory(base, "status-deltas"))) {
        const id = name.slice(0, -5);
        if (folded.has(id)) continue;
        const d = deltaAt(join(base, "status-deltas", name), id);
        if (d && live(base, id)) add(id, d.producer, d.logicalBytes);
      }
    }
    if (filtered || o.byAgent === true)
      for (const p of select(base, o)) {
        if (filtered) add(p.runId, p.producer, p.logicalBytes);
        if (p.agentRunId !== undefined) {
          const a = (byAgent[p.agentRunId] ??= { runs: 0, logicalBytes: 0 });
          a.runs++;
          a.logicalBytes += p.logicalBytes;
        }
      }
    if (signature !== fingerprint(JSON.stringify(readSnapshot(path, repo) ?? null))) continue;
    const physicalBytes = Number(s?.physicalBytes ?? 0);
    return {
      repo,
      runs,
      asOf,
      logicalBytes,
      physicalBytes,
      incomingBytes: Number(s?.incomingBytes ?? 0),
      pinnedBytes: Number(s?.pinnedBytes ?? 0),
      overCap: logicalBytes > high(root, config, physicalBytes).repo,
      ...(o.byProducer === true ? { byProducer: { ...byProducer } } : {}),
      ...(o.byAgent === true ? { byAgent: { ...byAgent } } : {}),
    };
  }
  return invalidRecord(path);
}

export async function hostSize(
  root: string,
  config: StoreConfig,
  o: SizeOptions,
): Promise<HostSizeReport> {
  checkDir(root);
  const repos: StoreSizeReport[] = [];
  const totals = {
    runs: 0,
    logicalBytes: 0,
    physicalBytes: 0,
    incomingBytes: 0,
    pinnedBytes: 0,
    overCap: false,
  };
  async function visit(base: string, repo: string) {
    const marker = join(base, ".repo.json");
    const r = record(marker);
    if (r) {
      if (r.repo !== repo || !repo) invalidRecord(marker);
      const result = await size({ base, repo, root, config, worktree: null }, o);
      repos.push(result);
      for (const key of [
        "runs",
        "logicalBytes",
        "physicalBytes",
        "incomingBytes",
        "pinnedBytes",
      ] as const)
        totals[key] += result[key];
      return;
    }
    for (const name of readdirSync(base)) {
      const next = join(base, name);
      if (!lstatSync(next).isDirectory()) continue;
      checkDir(next);
      await visit(next, repo ? repo + "/" + name : name);
    }
  }
  const v2 = directory(root, "v2");
  if (v2 !== undefined) await visit(v2, "");
  repos.sort((a, b) => (a.repo < b.repo ? -1 : 1));
  totals.overCap = totals.logicalBytes > high(root, config, totals.physicalBytes).host;
  return { repos, totals };
}
