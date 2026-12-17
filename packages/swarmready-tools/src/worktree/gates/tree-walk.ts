import { lstatSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";

import { shellQuote } from "../../shared/output.ts";
import { treeGate } from "../tree.ts";

export const gate = treeGate(
  64,
  ["recent-activity"],
  ({ target, entry, admin, registeredPaths, options, retry }) => {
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
        (path) => path.startsWith(target + sep) || path.startsWith(entry.path + sep),
      )
    )
      return nested;
    const clock = options.monotonic ?? (() => performance.now());
    const deadline = clock() + (options.walkBudgetMs ?? 1000);
    const cutoff = (options.now ?? Date.now)() - (options.minIdleHours ?? 24) * 3600000;
    const incomplete = { reason: "inspection-incomplete", next: retry };
    const stack = [target, admin];
    const recent = { reason: "recent-activity", next: retry };
    while (stack.length) {
      if (clock() >= deadline) return incomplete;
      const path = stack.pop();
      if (path === undefined) return incomplete;
      const stat = lstatSync(path);
      if (stat.mtimeMs > cutoff) return recent;
      if (!stat.isDirectory()) continue;
      if (!(stat.mode & 0o444)) return incomplete;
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
        if (name === ".git" && path !== target) return nested;
        entries.add(name);
        const child = join(path, name);
        if (item.isDirectory()) stack.push(child);
        else if (lstatSync(child).mtimeMs > cutoff) return recent;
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
  },
);
