import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";

import { treeGate } from "../tree.ts";

// A store may not exist yet. Resolve aliases in the existing prefix.
function canonical(path: string): string {
  let parent = path;
  const tail: string[] = [];
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    tail.unshift(basename(parent));
    parent = dirname(parent);
  }
  return resolve(realpathSync(parent), ...tail);
}

export const gate = treeGate(
  63,
  ["lfs-storage-in-checkout"],
  ({ treeConfig, target, admin, common, command }) => {
    const path = treeConfig.storage;
    const store = canonical(resolve(common, path || "lfs"));
    if ([target, admin].some((root) => store === root || store.startsWith(root + sep)))
      return { reason: "lfs-storage-in-checkout", next: command + " lfs env" };
    return undefined;
  },
);
