import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";
import { verified } from "../identity.ts";

export const gate: Gate = {
  order: 40,
  reasons: ["unreadable-git-identity"],
  check(context) {
    const { entry, target, sharedTarget, common, git } = context;
    const failure = {
      reason: "unreadable-git-identity",
      next:
        "git -C " +
        shellQuote(entry.adminUnknownAt ?? entry.path) +
        " rev-parse --absolute-git-dir",
    };
    if (sharedTarget || entry.sharedAdmin || target === undefined) return failure;
    try {
      const admin = verified(entry, target, common, git);
      if (admin === false) return failure;
      context.admin = admin;
      return undefined;
    } catch {
      return failure;
    }
  },
};
