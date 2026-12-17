import { treeGate } from "../tree.ts";

export const gate = treeGate(
  62,
  ["tracked-edits", "untracked-files"],
  ({ git, target, command }) => {
    // Status refreshes stale stat data in memory with optional locks off.
    // Porcelain diff can still write the index under the same settings.
    const status = git(target, ["status", "--porcelain", "--untracked-files=all", "-z"]);
    if (!status.length) return undefined;
    return {
      reason: status[0] === "?".charCodeAt(0) ? "untracked-files" : "tracked-edits",
      next:
        command +
        " -c core.excludesFile=/dev/null -c core.attributesFile=/dev/null --no-optional-locks -c status.showUntrackedFiles=normal -c core.fsmonitor=false status --porcelain --untracked-files=all",
    };
  },
);
