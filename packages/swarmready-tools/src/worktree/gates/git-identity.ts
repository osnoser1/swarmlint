import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";
import { verified } from "../identity.ts";

export const gate: Gate = {
  order: 40,
  reasons: ["unreadable-git-identity"],
  check({ entry, target, sharedTarget, common, git }) {
    const failure = {
      reason: "unreadable-git-identity",
      next: "git -C " + shellQuote(entry.path) + " rev-parse --absolute-git-dir",
    };
    if (sharedTarget || entry.sharedAdmin || target === undefined) return failure;
    try {
      return verified(entry, target, common, git) ? undefined : failure;
    } catch {
      return failure;
    }
  },
};
