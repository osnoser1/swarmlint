import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";

export const gate: Gate = {
  order: 55,
  reasons: ["container-mount", "nested-mount", "checkout-process", "unknown-checkout-process"],
  async check({ entry, target, admin, processes, options }, pass) {
    const view = await processes(
      pass.candidates.map(({ target, admin }) => ({ target, admin })),
      options.processAllowlist,
    );
    const next = "lsof -nP +D " + shellQuote(entry.path);
    if (view.failure !== undefined)
      return { reason: "unknown-checkout-process", next: next + " # " + view.failure };
    if (target !== undefined && view.match) {
      try {
        const result = view.match(target, options.processAllowlist, admin);
        if (result.nested !== undefined)
          return {
            reason: "nested-mount",
            next: "findmnt --target " + shellQuote(Buffer.from(result.nested, "latin1").toString()),
          };
        if (result.container === true)
          return { reason: "container-mount", next: "docker ps && podman ps" };
        if (result.active) return { reason: "checkout-process", next };
        if (result.uncertain !== undefined)
          return {
            reason: "unknown-checkout-process",
            next: next + " # " + JSON.stringify(result.uncertain),
          };
        if (view.partial === false) return undefined;
        return { reason: "unknown-checkout-process", next };
      } catch {
        return { reason: "unknown-checkout-process", next };
      }
    } else if (view.paths.some((path) => path === target || path.startsWith(target + "/")))
      return { reason: "checkout-process", next };
    return view.complete ? undefined : { reason: "unknown-checkout-process", next };
  },
};
