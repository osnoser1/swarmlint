import { shellQuote } from "../shared/output.ts";
import {
  defaultPassBudgetMs,
  evaluateEligibility,
  type CandidateEligibility,
  type EligibilityOptions,
  type EligibilityResult,
} from "./eligibility.ts";
import { inspectionTimeout, outsideLstatBatch } from "./git.ts";
import { utf8PathBytes, type CheckoutPins } from "./journal.ts";
import { captureCheckoutPins, pinsEqual, type LstatBatchFn } from "./recovery.ts";
import { hasUserinfo } from "./remote-url.ts";
import { createLinuxStallWitness } from "./stall-witness.ts";

// Default monotonic budgets for Step 5 (D_final), Step 6 (D_seal), Step 7 (D_commit).
export const defaultFinalBudgetMs = defaultPassBudgetMs;
export const defaultSealBudgetMs = 5000;
export const defaultCommitBudgetMs = 300_000;

export interface RevalidationOptions extends Omit<
  EligibilityOptions,
  "releasedAt" | "capturePeerGitBaseline" | "mountTable"
> {
  readonly releasedAt: number;
  readonly expectedPinsByTarget: ReadonlyMap<string, CheckoutPins>;
  readonly sealBudgetMs?: number;
  readonly commitBudgetMs?: number;
  readonly lstatBatch?: LstatBatchFn;
}

// Step 5: repeat every gate from scratch under the same uninterrupted admission
// with releasedAt freshness (F4), live evidence pin horizon > now + D_seal + D_commit,
// peer .git baseline capture (O9), and Step 1 (dev, ino, birthtimeNs) pin verification.
export async function revalidateCandidates(
  options: RevalidationOptions,
): Promise<EligibilityResult> {
  const now = options.now ?? Date.now;
  const monotonic = options.monotonic ?? (() => performance.now());
  const passBudgetMs = options.passBudgetMs ?? defaultFinalBudgetMs;
  const deadlineMs = options.deadlineMs ?? monotonic() + passBudgetMs;
  const sealBudgetMs = options.sealBudgetMs ?? defaultSealBudgetMs;
  const commitBudgetMs = options.commitBudgetMs ?? defaultCommitBudgetMs;
  const neededUntil = now() + sealBudgetMs + commitBudgetMs;
  const witness = options.stallWitness ?? createLinuxStallWitness();

  const proof =
    options.proof === undefined
      ? undefined
      : {
          ...options.proof,
          neededUntil: Math.max(options.proof.neededUntil, neededUntil),
        };

  const evalOptions: EligibilityOptions = {
    ...options,
    stallWitness: witness,
    monotonic,
    passBudgetMs,
    deadlineMs,
    releasedAt: options.releasedAt,
    ...(proof === undefined ? {} : { proof }),
    capturePeerGitBaseline: true,
  };
  delete evalOptions.mountTable;
  const eligibility = await evaluateEligibility(evalOptions);

  const rawListNext = "git -C " + shellQuote(options.repo) + " worktree list --porcelain";
  const listNext = hasUserinfo(rawListNext) ? "swarmready help worktree" : rawListNext;
  const safeRetryFor = (item: CandidateEligibility): string => {
    const retryNext = options.singlePathRetry?.(item.context) ?? item.context.retry;
    return hasUserinfo(retryNext) ? "swarmready help worktree" : retryNext;
  };
  const commonBytes = utf8PathBytes(eligibility.common);
  const updated: CandidateEligibility[] = [];

  for (const item of eligibility.candidates) {
    if (item.decision.verdict !== "pass") {
      updated.push(item);
      continue;
    }
    const target = item.target;
    const admin = item.admin;
    if (target === undefined || admin === undefined) {
      updated.push({
        ...item,
        decision: { verdict: "keep", reason: "checkout-changed", next: listNext },
      });
      continue;
    }
    const expectedPins = options.expectedPinsByTarget.get(target);
    if (expectedPins === undefined) {
      updated.push({
        ...item,
        decision: { verdict: "keep", reason: "checkout-changed", next: listNext },
      });
      continue;
    }
    const remaining = Math.min(inspectionTimeout, Math.floor(deadlineMs - monotonic()));
    if (remaining <= 0) {
      updated.push({
        ...item,
        decision: {
          verdict: "keep",
          reason: "inspection-timeout",
          next: safeRetryFor(item),
        },
      });
      continue;
    }
    const livePins = await captureCheckoutPins(utf8PathBytes(target), utf8PathBytes(admin), {
      commonBytes,
      witness,
      lstatBatch: options.lstatBatch ?? ((paths) => outsideLstatBatch(paths, remaining)),
    });
    if (!livePins.ok) {
      const timedOut = livePins.reason === "inspection-timeout";
      updated.push({
        ...item,
        decision: {
          verdict: "keep",
          reason: timedOut ? "inspection-timeout" : "checkout-changed",
          next: timedOut ? safeRetryFor(item) : listNext,
        },
      });
      continue;
    }
    if (!pinsEqual(expectedPins, livePins.pins)) {
      updated.push({
        ...item,
        decision: { verdict: "keep", reason: "checkout-changed", next: listNext },
      });
      continue;
    }
    updated.push(item);
  }

  return {
    ...eligibility,
    candidates: updated,
  };
}
