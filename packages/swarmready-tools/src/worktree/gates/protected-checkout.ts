import { relative, isAbsolute, dirname } from "node:path";

import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";

export const gate: Gate = {
  order: 30,
  reasons: ["primary-checkout", "invoking-checkout"],
  check({ entry, options, target, gitRepo, sharedTarget, retry }) {
    if (entry.primary)
      return { reason: "primary-checkout", next: gitRepo + " rev-parse --git-common-dir" };
    if (target === undefined || sharedTarget) return undefined;
    const path = relative(target, options.cwd);
    if (path !== ".." && !path.startsWith("../") && !isAbsolute(path))
      return {
        reason: "invoking-checkout",
        next: "(cd " + shellQuote(dirname(target)) + " && " + retry + ")",
      };
    return undefined;
  },
};
