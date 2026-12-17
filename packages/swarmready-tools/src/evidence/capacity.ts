import { statfsSync } from "node:fs";
import { join } from "node:path";

import { shellQuote, ToolError, withMaintenanceLock } from "../shared/index.ts";
import { requestPrune, threshold, usage } from "./accounting.ts";
import type { Hooks } from "./ingest.ts";
import { bindRepo, preflight, refuse } from "./layout.ts";
import { evictBatch, maintain, repositories, type Eviction } from "./maintenance.ts";
import { high, settings } from "./settings.ts";
import type { EvidenceWarning, MetricsReport, MetricLabels, StoreConfig } from "./types.ts";

function limits(repo: string, config: StoreConfig, total: number, free: number, physical: number) {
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
      "Invalid evidence quotas for " + repo + ".",
      "Set nonnegative byte limits with low <= soft <= high and a positive run cap within the ceiling. Supply every watermark, pin warning and headroom for explicit quotas.",
    );
  return { hostHigh, hostLow, hostSoft, repoHigh, repoLow, repoSoft, pinned };
}

function warn(warnings: EvidenceWarning[], repo: string, error: unknown) {
  const config = error instanceof ToolError && error.code === "EVIDENCE_CONFIG";
  const nextAction = config
    ? error.nextAction
    : "swarmready evidence reconcile --repo " + shellQuote(repo) + " --apply";
  if (!warnings.some((w) => w.nextAction === nextAction && w.message.includes(repo)))
    warnings.push({
      code: config ? error.code : "EVIDENCE_IO",
      message: config
        ? error.message
        : "Maintenance unavailable for " + repo + ". Run " + nextAction + ".",
      nextAction,
    });
}

function request(base: string, repo: string, warnings: EvidenceWarning[]) {
  try {
    requestPrune(base, Date.now(), repo);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const path = join(base, "prune-requests");
    if (!warnings.some((w) => w.path === path && w.message === message))
      warnings.push({
        code: error instanceof ToolError ? error.code : "EVIDENCE_IO",
        message,
        path,
        nextAction:
          error instanceof ToolError
            ? error.nextAction
            : "swarmready evidence prune --repo " + shellQuote(repo) + " --apply",
      });
  }
}

function inventory(
  root: string,
  config: StoreConfig,
  hooks: Hooks,
  warnings?: EvidenceWarning[],
  target?: string,
) {
  const { bsize, blocks, bavail } = (hooks.statfs ?? statfsSync)(root);
  const events = !warnings;
  const readings = [];
  for (const repo of repositories(root)) {
    try {
      const s = usage(
        join(root, "v2", repo),
        repo,
        events ? Infinity : threshold(config) * 4,
        events,
      );
      readings.push({ repo, s });
    } catch (error) {
      if (!warnings) throw error;
      warn(warnings, repo, error);
      // A missing reading must not suppress validation of the target repo quotas.
      if (repo === target) readings.push({ repo, s: undefined });
    }
  }
  const physical = readings.reduce((n, row) => n + (row.s?.physicalBytes ?? 0), 0);
  const rows = [];
  for (const { repo, s } of readings) {
    try {
      const q = limits(repo, settings(config, repo), bsize * blocks, bsize * bavail, physical);
      if (s) rows.push({ repo, s, q });
    } catch (error) {
      if (!warnings || repo === target) throw error;
      warn(warnings, repo, error);
    }
  }
  return { host: rows.reduce((n, row) => n + row.s.logicalBytes, 0), rows };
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
  const { rows, host } = inventory(root, config, hooks);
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
    const { host, rows } = inventory(root, config, hooks, warnings, repo);
    const current = rows.find((row) => row.repo === repo);
    if (!current && !emergency) return preflight(base, local, estimate, hooks);
    if (current && (current.s.logicalBytes > current.q.repoSoft || host > current.q.hostSoft))
      request(base, repo, warnings);
    if (current && (current.s.pinnedBytes ?? 0) > current.q.pinned) {
      const nextAction = "swarmready evidence list --repo " + shellQuote(repo) + " --pinned";
      warnings.push({
        code: "EVIDENCE_PINNED_BYTES",
        message: "Review pin expiry with " + nextAction + ".",
        nextAction,
      });
    }
    const plans = new Map<string, Eviction["buckets"]>();
    async function evict(reason: Eviction["reason"], low: number) {
      const single = reason === "repo_high";
      function done() {
        if (!remaining()) return true;
        if (reason === "disk_headroom") return available();
        if (single) return usage(base, repo).logicalBytes <= low;
        return inventory(root, config, hooks, warnings).host <= low;
      }
      const ranked = rows
        .filter((row) => !single || row.repo === repo)
        .sort(
          (a, b) =>
            b.s.logicalBytes - b.q.repoLow - (a.s.logicalBytes - a.q.repoLow) ||
            (a.repo < b.repo ? -1 : 1),
        );
      for (let priority = 0; priority <= (emergency ? 3 : 2); priority++)
        for (const { repo: key } of ranked) {
          if (plans.get(key)?.has(priority) === false) continue;
          if (done()) return;
          const dir = join(root, "v2", key);
          const effective = settings(config, key);
          try {
            let buckets = plans.get(key);
            if (!buckets) {
              buckets = new Map();
              const report = await maintain(
                root,
                key,
                effective,
                hooks,
                { apply: true, maxWorkMs: remaining() },
                true,
                { reason, buckets },
              );
              plans.set(key, buckets);
              const issue = report.issues.find((item) => !item.path.endsWith(".invalid"));
              if (issue) {
                // A failed prune request may already have reported this marker.
                const index = warnings.findIndex(
                  (w) => w.path === join(dir, "prune-requests") && w.message === issue.message,
                );
                const warning: EvidenceWarning = {
                  code: issue.code,
                  message: issue.message,
                  path: issue.path,
                };
                if (issue.nextAction !== undefined) warning.nextAction = issue.nextAction;
                if (index < 0) warnings.push(warning);
                else warnings[index] = warning;
              }
            }
            const ids = buckets.get(priority);
            if (ids)
              await evictBatch(
                dir,
                key,
                effective,
                hooks,
                ids,
                priority,
                reason,
                done,
                emergency ? remaining() : 0,
              );
          } catch (error) {
            const timeout = error instanceof ToolError && error.code === "EVIDENCE_LOCK_TIMEOUT";
            if (!timeout || !emergency) plans.set(key, new Map());
            request(dir, key, warnings);
            if (!timeout) warn(warnings, key, error);
          }
        }
    }
    if (!emergency && current && current.s.logicalBytes > current.q.repoHigh)
      await evict("repo_high", current.q.repoLow);
    if (remaining() && (emergency || (current && host > current.q.hostHigh)))
      await withMaintenanceLock(
        join(root, "host-eviction.lock.sqlite"),
        () => evict(emergency ? "disk_headroom" : "host_high", current?.q.hostLow ?? 0),
        { waitMs: emergency ? remaining() : 0 },
      );
  } catch (error) {
    if (error instanceof ToolError && error.code === "EVIDENCE_CONFIG") throw error;
    request(base, repo, warnings);
    if (!(error instanceof ToolError && error.code === "LOCK_BUSY")) warn(warnings, repo, error);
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
    const { host, rows } = inventory(root, config, hooks, warnings);
    const row = rows.find((r) => r.repo === repo);
    if (row) {
      const { s, q } = row;
      if (s.logicalBytes > q.repoSoft || host > q.hostSoft)
        request(join(root, "v2", repo), repo, warnings);
      if (s.logicalBytes > q.repoHigh || host > q.hostHigh) {
        const nextAction = "swarmready evidence list --repo " + shellQuote(repo);
        warnings.push({
          code: "EVIDENCE_OVER_CAP",
          nextAction,
          message:
            "Logical evidence usage exceeds the high watermark. Review pins and open change requests with " +
            nextAction +
            ".",
        });
        return true;
      }
    }
  } catch (error) {
    warn(warnings, repo, error);
  }
  return false;
}
