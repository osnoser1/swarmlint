import { relative, isAbsolute } from "node:path";

import type { Gate } from "../gate.ts";

export const gate: Gate = {
  order: 30,
  check({ entry, options, target, next }) {
    if (entry.primary) return { reason: "primary-checkout", next };
    const path = relative(target(), options.cwd);
    if (path !== ".." && !path.startsWith("../") && !isAbsolute(path))
      return { reason: "invoking-checkout", next };
    return undefined;
  },
};
