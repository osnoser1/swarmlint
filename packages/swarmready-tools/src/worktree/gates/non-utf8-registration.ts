import type { Gate } from "../gate.ts";
export const gate: Gate = {
  order: 0,
  check: ({ entry, next }) => (entry.valid ? undefined : { reason: "non-utf8-registration", next }),
};
