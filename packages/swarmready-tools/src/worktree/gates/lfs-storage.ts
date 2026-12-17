import { resolve, sep } from "node:path";

import { outside } from "../git.ts";
import { treeGate } from "../tree.ts";

export const gate = treeGate(
  63,
  ["lfs-storage-in-checkout"],
  async ({ treeConfig, target, admin, common, command }, pass) => {
    const path = treeConfig.storage;
    const key = resolve(common, path || "lfs");
    const cache = (pass.storage ??= new Map<string, Promise<string>>());
    const pending = cache.get(key) ?? outside("storage", key);
    cache.set(key, pending);
    const store = await pending;
    if ([target, admin].some((root) => store === root || store.startsWith(root + sep)))
      return { reason: "lfs-storage-in-checkout", next: command + " lfs env" };
    return undefined;
  },
);
