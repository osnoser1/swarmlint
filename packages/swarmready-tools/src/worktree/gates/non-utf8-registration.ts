import type { Gate } from "../gate.ts";
export const gate: Gate = {
  order: 0,
  reasons: ["non-utf8-registration"],
  check: ({ entry, gitRepo }) =>
    !entry.valid
      ? {
          reason: "non-utf8-registration",
          next: gitRepo + " worktree list --porcelain -z | od -An -tx1",
        }
      : undefined,
};
