import { shellQuote } from "../../shared/output.ts";
import { matches, type Pull } from "../forge.ts";
import type { Gate } from "../gate.ts";

function valid(p: Pull) {
  return (
    Number.isSafeInteger(p.number) &&
    p.number > 0 &&
    typeof p.repository === "string" &&
    p.repository.length > 0 &&
    typeof p.branch === "string" &&
    p.branch.length > 0 &&
    typeof p.head === "string" &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(p.head) &&
    ["open", "merged", "closed"].includes(p.state) &&
    p.labelsComplete === true &&
    Array.isArray(p.labels) &&
    p.labels.every((label) => typeof label === "string" && label.length > 0)
  );
}

export const gate: Gate = {
  order: 200,
  reasons: ["unknown-pr", "open-pr", "unpublished-head"],
  async check({ options: { forge, releasedAt }, entry: { branch, head }, gitRepo }) {
    if (branch === null) return undefined;
    const next = forge
      ? "gh pr list --repo " +
        shellQuote(forge.repository) +
        " --state all --head " +
        shellQuote(branch) +
        " --limit 100"
      : "swarmready help worktree";
    const unknown = { reason: "unknown-pr", next };
    if (!forge) return unknown;
    try {
      const result = await forge.lookup(branch);
      const now = forge.now();
      if (
        result.complete !== true ||
        !Number.isFinite(result.observedAt) ||
        !Number.isFinite(result.expiresAt) ||
        !Number.isFinite(forge.maxAgeMs) ||
        forge.maxAgeMs <= 0 ||
        !Number.isFinite(now) ||
        (releasedAt !== undefined && result.observedAt < releasedAt) ||
        result.observedAt > now ||
        now - result.observedAt > forge.maxAgeMs ||
        result.expiresAt <= now ||
        !Array.isArray(result.pulls) ||
        !result.pulls.every(valid)
      )
        return unknown;
      const pulls = result.pulls.filter((p) => matches(p, forge.repository, branch));
      if (pulls.some((p) => p.state === "open")) return { reason: "open-pr", next };
      const pull = pulls[0];
      if (!pull || pulls.length !== 1) return unknown;
      if (pull.head !== head)
        return { reason: "unpublished-head", next: gitRepo + " log -1 " + head + " --" };
      if (
        result.upstream === "present" ||
        (result.upstream === "deleted" && result.retained_head_sha === head)
      )
        return undefined;
      return { reason: "unknown-pr", next: result.next ?? next };
    } catch {
      return unknown;
    }
  },
};
