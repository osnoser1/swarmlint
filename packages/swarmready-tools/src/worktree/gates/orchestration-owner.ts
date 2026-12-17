import type { Gate } from "../gate.ts";

export const gate: Gate = {
  order: 90,
  reasons: ["active-orchestration-owner", "unknown-orchestration-owner"],
  check(context) {
    const state = context.ownership.check(context);
    if (state !== "clear")
      return { reason: state + "-orchestration-owner", next: context.ownership.next };
    return undefined;
  },
};
