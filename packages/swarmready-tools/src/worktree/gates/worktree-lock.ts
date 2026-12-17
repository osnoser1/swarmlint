import type { Gate } from "../gate.ts";
export const gate: Gate = {
  order: 10,
  check: ({ entry, next }) => (entry.locked ? { reason: "worktree-lock", next } : undefined),
};
