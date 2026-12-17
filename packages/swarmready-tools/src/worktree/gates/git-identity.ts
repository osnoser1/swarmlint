import type { Gate } from "../gate.ts";
import { verified } from "../identity.ts";

export const gate: Gate = {
  order: 40,
  reasons: ["unreadable-git-identity"],
  async check(context) {
    const { entry, candidate, identityNext, common, git } = context;
    const failure = { reason: "unreadable-git-identity", next: identityNext };
    if (candidate === undefined) return failure;
    try {
      const admin = await verified(entry, candidate, common, git);
      if (admin === false) return failure;
      context.admin = admin;
      return undefined;
    } catch {
      return failure;
    }
  },
};
