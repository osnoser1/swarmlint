import { readdirSync } from "node:fs";

import { treeGate } from "../tree.ts";

const markers = new Set([
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "sequencer",
  "BISECT_LOG",
  "BISECT_START",
]);
export const gate = treeGate(60, ["git-operation"], ({ admin, command }) => {
  if (readdirSync(admin).some((name) => markers.has(name)))
    return {
      reason: "git-operation",
      next: command + " --no-optional-locks -c core.fsmonitor=false status",
    };
  return undefined;
});
