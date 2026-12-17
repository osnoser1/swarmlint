import type { Gate } from "../gate.ts";
export const gate: Gate = {
  order: 20,
  check: ({ entry, next }) =>
    entry.prunable ? { reason: "prunable-registration", next } : undefined,
};
