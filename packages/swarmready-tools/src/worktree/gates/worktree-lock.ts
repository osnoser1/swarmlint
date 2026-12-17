import type { Gate } from "../gate.ts";
export const gate: Gate = {
  order: 10,
  reasons: ["worktree-lock"],
  check: ({ entry, gitRepo }) =>
    entry.locked
      ? { reason: "worktree-lock", next: gitRepo + " worktree list --porcelain" }
      : undefined,
};
