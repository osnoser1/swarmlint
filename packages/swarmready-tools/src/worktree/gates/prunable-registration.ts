import type { Gate } from "../gate.ts";
export const gate: Gate = {
  order: 20,
  reasons: ["prunable-registration"],
  check: ({ entry, gitRepo }) =>
    entry.prunable
      ? { reason: "prunable-registration", next: gitRepo + " worktree list --verbose" }
      : undefined,
};
