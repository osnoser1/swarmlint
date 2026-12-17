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
      next: "find " + shellQuote(target) + " -name .git -o -name HEAD",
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
    let recent = false;
    while (stack.length) {
      if (clock() >= deadline) return incomplete;
      const path = stack.pop();
      if (path === undefined) return incomplete;
      const stat = lstatSync(path);
      if (stat.mtimeMs > cutoff) recent = true;
      if (!stat.isDirectory()) continue;
      if (!(stat.mode & 0o444)) return incomplete;
      const names = readdirSync(path, { encoding: "buffer" });
      const entries = new Set<string>();
      for (const bytes of names) {
        if (clock() >= deadline) return incomplete;
        const name = bytes.toString();
        if (!Buffer.from(name).equals(bytes)) return incomplete;
        if (name === ".git" && path !== target) return nested;
        entries.add(name);
        stack.push(join(path, name));
      }
      if (
        entries.has("HEAD") &&
        entries.has("objects") &&
        (entries.has("config") || entries.has("refs"))
      )
        return nested;
    }
    if (clock() >= deadline) return incomplete;
    if (recent) return { reason: "recent-activity", next: retry };
    return undefined;
  },
);
