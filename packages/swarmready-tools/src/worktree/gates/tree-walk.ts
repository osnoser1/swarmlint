import { lstatSync, readdirSync, type Stats } from "node:fs";
import { dirname, join, sep } from "node:path";

import { shellQuote } from "../../shared/output.ts";
import { mountReadOnly } from "../mounts.ts";
import { treeGate } from "../tree.ts";

export function unremovableNext(target: string): string {
  return "chmod -R u+rwX " + shellQuote(target) + " # or fix ownership/mount before retrying";
}

function ownedWritableDir(stat: Stats, euid: number | undefined): boolean {
  if (!stat.isDirectory()) return false;
  if (euid !== undefined && stat.uid !== euid) return false;
  return (stat.mode & 0o700) === 0o700;
}

// F15 best-effort removability precheck for parent dirs and mount read-only status.
export function checkRemovabilityRoot(
  target: string,
  admin: string,
  mountTable?: import("../mounts.ts").Table,
): boolean {
  const euid = process.geteuid?.();
  if (mountTable !== undefined) {
    if (mountReadOnly(mountTable, target) || mountReadOnly(mountTable, admin)) return false;
  }
  for (const [dir, entry] of [
    [dirname(target), target],
    [dirname(admin), admin],
  ] as const) {
    const parentStat = lstatSync(dir);
    if (!ownedWritableDir(parentStat, euid)) return false;
    const entryStat = lstatSync(entry);
    if ((parentStat.mode & 0o1000) !== 0 && euid !== undefined && entryStat.uid !== euid)
      return false;
    if (!ownedWritableDir(entryStat, euid)) return false;
  }
  return true;
}

function insideExcluded(path: string, excluded: readonly string[]): boolean {
  return excluded.some((prefix) => path === prefix || path.startsWith(prefix + sep));
}

export const gate = treeGate(64, ["recent-activity", "unremovable-entry"], (context) => {
  const { target, entry, admin, registeredPaths, options, retry } = context;
  const excluded = options.excludedSubtrees?.get(target) ?? [];
  const nested = {
    reason: "nested-repository",
    next:
      "find " +
      shellQuote(target) +
      " " +
      shellQuote(admin) +
      " -mindepth 1 -name .git ! -samefile " +
      shellQuote(join(target, ".git")) +
      " -print -prune -o -name objects -type d -exec test -f {}/../HEAD \\; -print -prune",
  };
  if (
    registeredPaths.some(
      (path) =>
        !insideExcluded(path, excluded) &&
        (path.startsWith(target + sep) || path.startsWith(entry.path + sep)),
    )
  )
    return nested;
  const clock = options.monotonic ?? (() => performance.now());
  const walkDeadline = clock() + (options.walkBudgetMs ?? 1000);
  const deadline =
    options.deadlineMs === undefined ? walkDeadline : Math.min(walkDeadline, options.deadlineMs);
  const cutoff = (options.now ?? Date.now)() - (options.minIdleHours ?? 24) * 3600000;
  const incomplete = { reason: "inspection-incomplete", next: retry };
  const unremovable = { reason: "unremovable-entry", next: unremovableNext(target) };
  const euid = process.geteuid?.();
  const mountTable = context.mountTable ?? options.mountTable;
  if (mountTable !== undefined) {
    if (mountReadOnly(mountTable, target) || mountReadOnly(mountTable, admin)) return unremovable;
  }
  for (const [parentDir, rootEntry] of [
    [dirname(target), target],
    [dirname(admin), admin],
  ] as const) {
    const parentStat = lstatSync(parentDir);
    if (!ownedWritableDir(parentStat, euid)) return unremovable;
    if ((parentStat.mode & 0o1000) !== 0) {
      const entryStat = lstatSync(rootEntry);
      if (euid !== undefined && entryStat.uid !== euid) return unremovable;
    }
  }
  const stack = [target, admin];
  const recent = { reason: "recent-activity", next: retry };
  while (stack.length) {
    if (clock() >= deadline) return incomplete;
    const path = stack.pop();
    if (path === undefined) return incomplete;
    if (insideExcluded(path, excluded)) continue;
    const stat = lstatSync(path);
    if (stat.mtimeMs > cutoff) return recent;
    if (!stat.isDirectory()) continue;
    if (!(stat.mode & 0o444)) return incomplete;
    if (!ownedWritableDir(stat, euid)) return unremovable;
    const sticky = (stat.mode & 0o1000) !== 0;
    const names = readdirSync(path, { withFileTypes: true });
    // Dirent decodes names. Check the raw bytes only when decoding may have lost data.
    if (
      names.some((item) => item.name.includes("\uFFFD")) &&
      readdirSync(path, { encoding: "buffer" }).some(
        (raw) => !Buffer.from(raw.toString()).equals(raw),
      )
    )
      return incomplete;
    const entries = new Set<string>();
    for (const item of names) {
      const name = item.name;
      if (clock() >= deadline) return incomplete;
      const child = join(path, name);
      if (insideExcluded(child, excluded)) continue;
      if (name === ".git" && path !== target) return nested;
      entries.add(name);
      if (item.isDirectory()) stack.push(child);
      else {
        const childStat = lstatSync(child);
        if (childStat.mtimeMs > cutoff) return recent;
        if (sticky && euid !== undefined && childStat.uid !== euid) return unremovable;
      }
    }
    if (
      entries.has("HEAD") &&
      entries.has("objects") &&
      (entries.has("config") || entries.has("refs"))
    )
      return nested;
  }
  if (clock() >= deadline) return incomplete;
  return undefined;
});
