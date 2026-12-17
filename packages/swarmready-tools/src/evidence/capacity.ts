import { statfsSync } from "node:fs";
import { join } from "node:path";

import { ToolError, withMaintenanceLock } from "../shared/index.ts";
import { requestPrune, threshold, usage } from "./accounting.ts";
import type { Hooks } from "./ingest.ts";
import { bindRepo, preflight, refuse } from "./layout.ts";
import { maintain, repositories, type Eviction } from "./maintenance.ts";
import { high, settings } from "./settings.ts";
import type { EvidenceWarning, MetricsReport, MetricLabels, StoreConfig } from "./types.ts";

function limits(config: StoreConfig, total: number, free: number, physical: number) {
  const q = config.quotas ?? {};
  const { hostHigh, repoHigh } = high(config, total, free, physical);
  const repoLow = q.repoLowBytes ?? Math.round(repoHigh * 0.6);
  const hostLow = q.hostLowBytes ?? Math.round(hostHigh * 0.6);
  const repoSoft = q.repoSoftBytes ?? Math.round(repoHigh * 0.8);
  const hostSoft = q.hostSoftBytes ?? Math.round(hostHigh * 0.8);
  const pinned = q.repoPinnedWarnBytes ?? Math.round(repoHigh * 0.5);
  const run = q.maxRunBytes ?? 134217728;
  const ceiling = q.maxRunCeilingBytes ?? 1073741824;
  if (
    [
      hostLow,
      hostSoft,
      hostHigh,
      repoLow,
      repoSoft,
      repoHigh,
      pinned,
      run,
      ceiling,
      q.diskHeadroomBytes ?? 0,
    ].some((v) => !Number.isSafeInteger(v) || v < 0) ||
    (q.strategy !== undefined && !["explicit", "host-derived"].includes(q.strategy)) ||
    run <= 0 ||
    run > ceiling ||
    hostLow > hostSoft ||
    hostSoft > hostHigh ||
    repoLow > repoSoft ||
    repoSoft > repoHigh ||
    (q.strategy === "explicit" &&
      [
        q.repoLowBytes,
        q.repoSoftBytes,
        q.repoHighBytes,
        q.hostLowBytes,
        q.hostSoftBytes,
        q.hostHighBytes,
        q.repoPinnedWarnBytes,
        q.diskHeadroomBytes,
      ].some((v) => v == null))
  )
    refuse(
      "EVIDENCE_CONFIG",
      "Invalid evidence quotas.",
      "Set nonnegative byte limits with low <= soft <= high and a positive run cap within the ceiling. Supply every watermark, pin warning and headroom for explicit quotas.",
    );
  return { hostHigh, hostLow, hostSoft, repoHigh, repoLow, repoSoft, pinned };
}

function inventory(root: string, config: StoreConfig, hooks: Hooks, events = false) {
  const { bsize, blocks, bavail } = (hooks.statfs ?? statfsSync)(root);
  const keys = repositories(root);
  const rows = keys.map((repo) => {
    const s = usage(
      join(root, "v2", repo),
      repo,
      events ? Infinity : threshold(config) * 4,
      events,
    );
    return { repo, s };
  });
  const host = rows.reduce((n, row) => n + row.s.logicalBytes, 0);
  const physical = rows.reduce((n, row) => n + (row.s.physicalBytes ?? 0), 0);
  return {
    host,
    rows: rows.map(({ repo, s }) => ({
      repo,
      s,
      q: limits(settings(config, repo), bsize * blocks, bsize * bavail, physical),
    })),
  };
}

export function metrics(
  root: string,
  config: StoreConfig,
  hooks: Hooks,
  scope: { all: true } | { repo: string } | { worktree: string },
): MetricsReport {
  const samples: MetricsReport["samples"] = [];
  const key =
    "all" in scope ? undefined : bindRepo("repo" in scope ? scope.repo : scope, config).repo;
  const { rows, host } = inventory(root, config, hooks, true);
  for (const { repo, s, q } of rows) {
    if (key !== undefined && key !== repo) continue;
    function emit(name: string, value: number, labels: MetricLabels = { repo }) {
      samples.push({
        name: "agent_evidence_" + name,
        type: name.endsWith("_total") ? "counter" : "gauge",
        labels,
        value,
      });
    }
    emit("physical_bytes", s.physicalBytes ?? 0);
    emit("logical_bytes", s.logicalBytes);
    emit("incoming_bytes", s.incomingBytes ?? 0);
    emit("pinned_bytes", s.pinnedBytes ?? 0);
    emit("runs", s.runs, { repo, state: "valid" });
    emit("runs", s.invalid ?? 0, { repo, state: "invalid" });
    emit("over_cap", Number(s.logicalBytes > q.repoHigh || host > q.hostHigh));
    emit("pending_markers", s.pending);
    emit("prune_last_success_timestamp_seconds", s.lastSuccess ?? 0);
    for (const producer of Object.keys(s.byProducer).sort())
      emit("producer_logical_bytes", s.byProducer[producer]?.logicalBytes ?? 0, { repo, producer });
    for (const name of ["invalid_blob_repairs_total", "emlink_fallback_total"])
      emit(name, s.counters["agent_evidence_" + name] ?? 0);
    for (const reason of ["ttl", "repo_high", "host_high", "disk_headroom"] as const)
      emit("evictions_total", s.evictions?.[reason] ?? 0, { repo, reason });
  }
  return { samples };
}

export async function admit(
  root: string,
  repo: string,
  config: StoreConfig,
  hooks: Hooks,
  estimate: number,
  warnings: EvidenceWarning[],
): Promise<void> {
  const base = join(root, "v2", repo);
  const local = settings(config, repo);
  function available() {
    try {
      preflight(base, local, estimate, hooks);
      return true;
    } catch (error) {
      if (error instanceof ToolError && error.code === "EVIDENCE_DISK_HEADROOM") return false;
      throw error;
    }
  }
  const emergency = !available();
  const end = Date.now() + (emergency ? 30000 : 10000);
  function remaining() {
    return Math.max(0, end - Date.now());
  }
  try {
    const { host, rows } = inventory(root, config, hooks);
    const current = rows.find((row) => row.repo === repo);
    if (!current) return preflight(base, local, estimate, hooks);
    const { s, q } = current;
    if (s.logicalBytes > q.repoSoft || host > q.hostSoft) requestPrune(base, Date.now(), repo);
    if ((s.pinnedBytes ?? 0) > q.pinned)
      warnings.push({
        code: "EVIDENCE_PINNED_BYTES",
        message: "Pinned evidence exceeds the warning threshold. Review pin expiry.",
      });
    async function evict(reason: Eviction["reason"]) {
      const single = reason === "repo_high";
      function done() {
        if (reason === "disk_headroom") return available();
        if (single) return usage(base, repo).logicalBytes <= q.repoLow;
        return inventory(root, config, hooks).host <= q.hostLow;
      }
      const ranked = rows
        .filter((row) => !single || row.repo === repo)
        .sort(
          (a, b) =>
            b.s.logicalBytes - b.q.repoLow - (a.s.logicalBytes - a.q.repoLow) ||
            (a.repo < b.repo ? -1 : 1),
        );
      for (let priority = 0; priority <= (emergency ? 3 : 2); priority++)
        for (const row of ranked) {
          if (!remaining() || done()) return;
          await maintain(
            root,
            row.repo,
            settings(config, row.repo),
            hooks,
            { apply: true, maxWorkMs: remaining() },
            true,
            { reason, priority, done },
          );
        }
    }
    if (!emergency && s.logicalBytes > q.repoHigh) await evict("repo_high");
    if (remaining() && (emergency || host > q.hostHigh))
      await withMaintenanceLock(
        join(root, "host-eviction.lock.sqlite"),
        () => evict(emergency ? "disk_headroom" : "host_high"),
        { waitMs: remaining() },
      );
  } catch (error) {
    if (error instanceof ToolError && error.code === "EVIDENCE_CONFIG") throw error;
    try {
      requestPrune(base, Date.now(), repo);
    } catch {
      /* Keep physical admission independent of the advisory marker. */
    }
    warnings.push({
      code: "EVIDENCE_IO",
      message: "Inline maintenance unavailable. Run swarmready evidence prune --all --apply.",
    });
  }
  preflight(base, local, estimate, hooks);
}

export function burst(
  root: string,
  repo: string,
  config: StoreConfig,
  hooks: Hooks,
  warnings: EvidenceWarning[],
): boolean {
  try {
    const { host, rows } = inventory(root, config, hooks);
    const row = rows.find((r) => r.repo === repo);
    if (row) {
      const { s, q } = row;
      if (s.logicalBytes > q.repoSoft || host > q.hostSoft)
        requestPrune(join(root, "v2", repo), Date.now(), repo);
      if (s.logicalBytes > q.repoHigh || host > q.hostHigh) {
        warnings.push({
          code: "EVIDENCE_OVER_CAP",
          message:
            "Logical evidence usage exceeds the high watermark. Run swarmready evidence prune --all --apply.",
        });
        return true;
      }
    }
  } catch {
    warnings.push({
      code: "EVIDENCE_IO",
      message: "Logical usage unavailable. Run swarmready evidence reconcile --apply.",
    });
  }
  return false;
}
