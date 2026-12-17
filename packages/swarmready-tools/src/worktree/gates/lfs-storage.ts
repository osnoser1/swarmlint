import { resolve, sep } from "node:path";

import { outside } from "../git.ts";
import { treeGate } from "../tree.ts";

export const gate = treeGate(
  63,
  ["lfs-storage-in-checkout"],
  async ({ treeConfig, target, admin, common, command }) => {
    const path = treeConfig.storage;
    const store = await outside("storage", resolve(common, path || "lfs"));
    if ([target, admin].some((root) => store === root || store.startsWith(root + sep)))
      return { reason: "lfs-storage-in-checkout", next: command + " lfs env" };
    return undefined;
  },
);
