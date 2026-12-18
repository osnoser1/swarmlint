import { shellQuote } from "../../shared/output.ts";
import { matches, type Pull } from "../forge.ts";
import type { Gate } from "../gate.ts";

function validLabels(p: Pull) {
  return (
    p.labelsComplete === true &&
    Array.isArray(p.labels) &&
    p.labels.every((label) => typeof label === "string" && label.length > 0)
  );
}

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
    validLabels(p)
  );
}

export const gate: Gate = {
  order: 200,
  reasons: ["unknown-pr", "open-pr", "unpublished-head"],
  async check(context) {
    const {
      options,
      entry: { branch, head },
      gitRepo,
    } = context;
    const { forge, automatic, autoRetireEnabled, optOutLabels, releasedAt } = options;
    const retryNext = options.singlePathRetry?.(context) ?? context.retry;
    if (automatic === true) {
      if (autoRetireEnabled === false)
        return { reason: "automatic-retirement-opt-out", next: retryNext };
      if (autoRetireEnabled !== true)
        return { reason: "unverified-policy", next: "swarmready help worktree" };
    }
    if (branch === null) return undefined;
    const next = forge
      ? "gh pr list --repo " +
        shellQuote(forge.repository) +
        " --state all --head " +
        shellQuote(branch) +
        " --limit 100"
      : "swarmready help worktree";
    const unknown = { reason: "unknown-pr", next };
    const autoOptOut = { reason: "automatic-retirement-opt-out", next: retryNext };
    if (!forge) return automatic === true ? autoOptOut : unknown;
    try {
      const result = await forge.lookup(branch);
      const now = forge.now();
      const fresh =
        result.complete === true &&
        Number.isFinite(result.observedAt) &&
        Number.isFinite(result.expiresAt) &&
        Number.isFinite(forge.maxAgeMs) &&
        forge.maxAgeMs > 0 &&
        Number.isFinite(now) &&
        result.observedAt >= (releasedAt ?? -Infinity) &&
        result.observedAt <= now &&
        now - result.observedAt <= forge.maxAgeMs &&
        result.expiresAt > now;
      if (!fresh) return automatic === true ? autoOptOut : unknown;
      if (!Array.isArray(result.pulls)) return automatic === true ? autoOptOut : unknown;
      // B4: in automatic mode validate label completeness and opt-out labels
      // before generic unknown-pr so automatic opt-out is never masked.
      if (automatic === true) {
        const optOutSet = new Set((optOutLabels ?? []).map((label) => label.toLowerCase()));
        for (const pull of result.pulls) {
          if (!validLabels(pull)) return autoOptOut;
          if (
            typeof pull.repository === "string" &&
            typeof pull.branch === "string" &&
            matches(pull, forge.repository, branch) &&
            pull.labels.some((label) => optOutSet.has(label.toLowerCase()))
          )
            return autoOptOut;
        }
      }
      if (!result.pulls.every(valid)) return unknown;
      const pulls = result.pulls.filter((p) => matches(p, forge.repository, branch));
      if (pulls.some((p) => p.state === "open")) return { reason: "open-pr", next };
      const pull = pulls[0];
      if (!pull || pulls.length !== 1) return unknown;
      if (pull.head !== head)
        return { reason: "unpublished-head", next: gitRepo + " log -1 " + head + " --" };
      if (
        result.upstream === "present" ||
        (result.upstream === "deleted" && result.retained_head_sha === head)
      ) {
        context.forgeObservation = {
          observedAt: result.observedAt,
          expiresAt: result.expiresAt,
          maxAgeMs: forge.maxAgeMs,
        };
        return undefined;
      }
      return { reason: "unknown-pr", next: result.next ?? next };
    } catch {
      return automatic === true ? autoOptOut : unknown;
    }
  },
};
