import type { Gate } from "../gate.ts";
import { verifyBatch } from "../identity.ts";

export const gate: Gate = {
  order: 40,
  reasons: ["unreadable-git-identity"],
  async check(context, pass) {
    const { candidate, identityNext } = context;
    const failure = { reason: "unreadable-git-identity", next: identityNext };
    if (candidate === undefined) return failure;
    try {
      pass.verified ??= verifyBatch(pass.candidates);
      const admin = (await pass.verified).get(context);
      if (admin === undefined) return failure;
      context.admin = admin;
      return undefined;
    } catch {
      return failure;
    }
  },
};
