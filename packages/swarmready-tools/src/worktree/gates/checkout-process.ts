import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";

export const gate: Gate = {
  order: 91,
  reasons: ["checkout-process", "unknown-checkout-process"],
  check({ entry, target, processes }) {
    const { paths, complete } = processes();
    const next = "lsof -nP +D " + shellQuote(entry.path);
    if (paths.some((path) => path === target || path.startsWith(target + "/")))
      return { reason: "checkout-process", next };
    return complete ? undefined : { reason: "unknown-checkout-process", next };
  },
};
