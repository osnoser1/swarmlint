import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";
import { checkoutId } from "../observation.ts";

export const gate: Gate = {
  order: 91,
  reasons: ["checkout-process", "unknown-checkout-process"],
  check({ entry, target, processes }) {
    const { paths, identities, complete } = processes();
    const next = "lsof -nP +D " + shellQuote(entry.path);
    if (identities && target !== undefined) {
      try {
        if (identities.has(checkoutId(target))) return { reason: "checkout-process", next };
      } catch {
        return { reason: "unknown-checkout-process", next };
      }
    } else if (paths.some((path) => path === target || path.startsWith(target + "/")))
      return { reason: "checkout-process", next };
    return complete ? undefined : { reason: "unknown-checkout-process", next };
  },
};
