import { shellQuote } from "../../shared/output.ts";
import type { Gate } from "../gate.ts";
import { outside } from "../git.ts";
import { parseMounts } from "../mounts.ts";

// The local tree walk must never descend onto another mount. Read the
// kernel table once before touching even a skipped file or an admin marker.
async function points() {
  const raw = await outside("mounts", "/proc/self/mountinfo");
  return parseMounts(raw).map((m) => m.point);
}

export const gate: Gate = {
  order: 39,
  reasons: ["nested-mount"],
  async check({ candidate, retry }, pass) {
    if (process.platform !== "linux" || candidate === undefined) return undefined;
    try {
      pass.mountPoints ??= points();
      const mounted = await pass.mountPoints;
      for (const root of [candidate.target, candidate.admin]) {
        const prefix = Buffer.from(root + "/").toString("latin1");
        if (mounted.some((path) => path.startsWith(prefix)))
          return {
            reason: "nested-mount",
            next: "findmnt --submounts --target " + shellQuote(root),
          };
      }
      return undefined;
    } catch {
      return { reason: "inspection-incomplete", next: retry };
    }
  },
};
