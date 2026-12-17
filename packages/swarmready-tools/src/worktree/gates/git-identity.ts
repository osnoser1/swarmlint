import type { Gate } from "../gate.ts";
import { verified } from "../identity.ts";
export const gate: Gate = {
  order: 40,
  check: ({ entry, target, common, git, next }) =>
    verified(entry, target(), common, git)
      ? undefined
      : { reason: "unreadable-git-identity", next },
};
