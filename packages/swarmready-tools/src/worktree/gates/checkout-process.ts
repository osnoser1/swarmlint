import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";

export const gate: Gate = {
  order: 91,
  reasons: ["checkout-process", "unknown-checkout-process"],
  async check({ entry, target, processes, options }, pass) {
    const view = await processes(pass.candidates, options.processAllowlist);
    const next = "lsof -nP +D " + shellQuote(entry.path);
    if (view.failure !== undefined)
      return { reason: "unknown-checkout-process", next: next + " # " + view.failure };
    if (target !== undefined && view.match) {
      try {
        const result = view.match(target, options.processAllowlist);
        if (result.active) return { reason: "checkout-process", next };
        if (result.uncertain !== undefined)
          return {
            reason: "unknown-checkout-process",
            next: next + " # " + JSON.stringify(result.uncertain),
          };
        if (view.partial === false) return undefined;
      } catch {
        return { reason: "unknown-checkout-process", next };
      }
    } else if (view.paths.some((path) => path === target || path.startsWith(target + "/")))
      return { reason: "checkout-process", next };
    return view.complete ? undefined : { reason: "unknown-checkout-process", next };
  },
};
