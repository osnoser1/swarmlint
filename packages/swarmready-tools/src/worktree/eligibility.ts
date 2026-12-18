import { shellQuote } from "../shared/output.ts";
import type { Context, Failure, Options } from "./gate.ts";
import { policyRetry, validPolicy } from "./gates/protected-branch.ts";
import { gitProgram, requireProgram } from "./git-program.ts";
import {
  checkoutCeiling,
  discoverGit,
  inspectGit,
  inspectionTimeout,
  outside,
  peerGitSnapshot,
  type DiscoveryQuery,
  type GitInspection,
  type PeerGitEntry,
} from "./git.ts";
import { lookupIdentities, resolveIdentities } from "./identity-batch.ts";
import { checkIndex, gateVerdicts } from "./inventory.ts";
import { latin1PathBytes } from "./journal.ts";
import type { Table } from "./mounts.ts";
import { ownershipPass, type Ownership } from "./ownership.ts";
import type { StallWitnessProvider } from "./platform.ts";
import {
  createLinuxProcessMountProvider,
  type LinuxProcessMountProvider,
} from "./process-mount.ts";
import { registrations, type Registration } from "./registrations.ts";
import { hasUserinfo } from "./remote-url.ts";
import {
  createLinuxStallWitness,
  discoverWitnessScope,
  repoWitnessScope,
  StalledWitnessError,
} from "./stall-witness.ts";

// Default monotonic local inspection budget for Step 3 (D_pass) and Step 5 (D_final).
export const defaultPassBudgetMs = 5000;

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type EligibilityDecision =
  | { readonly verdict: "pass" }
  | ({ readonly verdict: "keep" } & Failure);

export interface CandidateEligibility {
  readonly entry: Registration;
  readonly target: string | undefined;
  readonly admin: string | undefined;
  readonly context: Context;
  readonly decision: EligibilityDecision;
}

export interface PeerGitBaseline {
  readonly rawPaths: readonly Buffer[];
  readonly entries: readonly PeerGitEntry[];
}

export interface EligibilityOptions extends Options {
  readonly passBudgetMs?: number;
  readonly processMount?: LinuxProcessMountProvider;
  readonly validationChildren?: ReadonlyMap<string, readonly string[]>;
  readonly capturePeerGitBaseline?: boolean;
  readonly runner?: GitInspection;
}

export interface EligibilityResult {
  readonly common: string;
  readonly cwd: string;
  readonly entries: readonly Registration[];
  readonly ownership: Ownership;
  readonly mountTable: Table | undefined;
  readonly processScanObservedAt: number;
  readonly peerGitBaseline?: PeerGitBaseline;
  readonly candidates: readonly CandidateEligibility[];
}

function scopedGit(
  git: GitInspection,
  path: string,
  target: string | undefined,
  remainingTimeout: () => number,
): GitInspection {
  return (cwd, args, ceiling) => {
    const cap = remainingTimeout();
    if (cap <= 0) throw new Error("Eligibility pass exceeded monotonic deadline");
    const effectiveCeiling =
      target !== undefined && (cwd === target || cwd === path) ? checkoutCeiling(target) : ceiling;
    return git(cwd, args, effectiveCeiling);
  };
}

// Verify that declared validation children are registered linked worktrees
// sharing the parent's canonical common dir (F3). Clones, bare repos, and
// foreign-common checkouts are never excluded.
function verifyValidationSubtrees(
  declared: ReadonlyMap<string, readonly string[]> | undefined,
  entries: readonly Registration[],
  targets: readonly (string | undefined)[],
  identities: readonly { candidate: { target: string; admin: string } | undefined }[],
  common: string,
): Map<string, string[]> {
  const verified = new Map<string, string[]>();
  if (declared === undefined || declared.size === 0) return verified;
  const linkedByTarget = new Map<string, { admin: string }>();
  const expectedAdminParent = common + "/worktrees/";
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const target = targets[i];
    const candidate = identities[i]?.candidate;
    if (
      entry !== undefined &&
      !entry.primary &&
      target !== undefined &&
      candidate !== undefined &&
      candidate.target === target &&
      candidate.admin.startsWith(expectedAdminParent)
    ) {
      linkedByTarget.set(target, { admin: candidate.admin });
    }
  }
  for (const [parentTarget, children] of declared.entries()) {
    const validChildren: string[] = [];
    for (const child of children) {
      if (
        child !== parentTarget &&
        child.startsWith(parentTarget + "/") &&
        linkedByTarget.has(child)
      ) {
        validChildren.push(child);
      }
    }
    if (validChildren.length > 0) verified.set(parentTarget, validChildren);
  }
  return verified;
}

// Step 3 (and Step 5 revalidation): establish live eligibility directly under
// the active withGitSelection pass, sharing gateVerdicts(contexts) without ever
// calling inventory() or reading any advisory cache (WL-live-retirement).
export async function evaluateEligibility(options: EligibilityOptions): Promise<EligibilityResult> {
  checkIndex();
  const monotonic = options.monotonic ?? (() => performance.now());
  const passBudgetMs = options.passBudgetMs ?? defaultPassBudgetMs;
  const deadlineMs = options.deadlineMs ?? monotonic() + passBudgetMs;
  const remainingTimeout = () =>
    Math.min(inspectionTimeout, Math.max(0, Math.floor(deadlineMs - monotonic())));

  const program = gitProgram();
  const git: GitInspection =
    options.runner ??
    ((cwd, args, ceiling) => {
      const cap = remainingTimeout();
      if (cap <= 0) return Promise.reject(new Error("Eligibility pass exceeded deadline"));
      return inspectGit(requireProgram(program), cwd, args, ceiling, cap);
    });
  const witness: StallWitnessProvider = options.stallWitness ?? createLinuxStallWitness();
  const processMount =
    options.processMount ??
    createLinuxProcessMountProvider({
      ...(options.processes === undefined ? {} : { processSource: options.processes }),
      witness,
      monotonic,
    });

  const { repo } = options;
  const discover = (query: DiscoveryQuery) =>
    discoverGit(program, repo, options.cwd, query, options.runner);
  const gitRepo = "git -C " + shellQuote(repo);

  const { entries, common, cwd } = await witness.wrapHelper(
    discoverWitnessScope(repo),
    async () => {
      const discoveredEntries = registrations(await discover("registrations"));
      const output = await discover("common-dir");
      if (output[output.length - 1] !== 10) throw new Error("Incomplete Git common directory");
      const cap = remainingTimeout();
      if (cap <= 0) throw new Error("Discovery exceeded monotonic deadline");
      const discoveredCommon = await outside("real", utf8.decode(output.subarray(0, -1)), "", cap);
      const cwdCap = remainingTimeout();
      if (cwdCap <= 0) throw new Error("Discovery exceeded monotonic deadline");
      const discoveredCwd = await outside("real", options.cwd, "", cwdCap);
      return { entries: discoveredEntries, common: discoveredCommon, cwd: discoveredCwd };
    },
  );

  const repoScope = repoWitnessScope(common);
  const ownership = await ownershipPass(
    options,
    entries.find((entry) => entry.head)?.head.length ?? 0,
    witness,
    repoScope,
  );

  let mountTable: Table | undefined = options.mountTable;
  let processScanObservedAt = monotonic();
  let scanPromise: ReturnType<LinuxProcessMountProvider["scanBatchWithSnapshot"]> | undefined;
  let activeContexts: Context[] = [];
  let effectiveOptions: Options | undefined;
  const processes: Context["processes"] = async (candidates, allow) => {
    scanPromise ??= processMount.scanBatchWithSnapshot(candidates, allow);
    const scanned = await scanPromise;
    processScanObservedAt = scanned.observedAt;
    if (options.mountTable === undefined) {
      mountTable = scanned.mountTable;
      if (mountTable !== undefined) {
        if (effectiveOptions !== undefined) effectiveOptions.mountTable = mountTable;
        for (const ctx of activeContexts) ctx.mountTable = mountTable;
      }
    }
    if (process.platform === "linux" && mountTable === undefined) {
      return {
        paths: [],
        complete: false,
        partial: true,
        failure: "Unreadable or invalid /proc/self/mountinfo",
      };
    }
    return scanned.view;
  };

  return witness.wrapHelper(repoScope, async () => {
    const effective: Options = {
      ...options,
      cwd,
      deadlineMs,
      ...(mountTable === undefined ? {} : { mountTable }),
    };
    effectiveOptions = effective;
    if (program === undefined || !(await validPolicy(effective, git)))
      delete effective.defaultBranch;
    const effectiveRetry = policyRetry(effective);
    const lookup = (data: string[]) => lookupIdentities(data, program ?? null);
    const { targets, shared, identities } = await resolveIdentities(
      entries,
      common,
      gitRepo,
      program === undefined ? lookup : (options.identityLookup ?? lookup),
    );

    const verifiedExcluded = verifyValidationSubtrees(
      options.validationChildren,
      entries,
      targets,
      identities,
      common,
    );
    if (verifiedExcluded.size > 0) effective.excludedSubtrees = verifiedExcluded;

    const registeredPaths = [
      ...entries.filter((e) => e.pathValid).map((e) => e.path),
      ...targets.filter((t) => t !== undefined),
    ];

    const contexts = entries.map((entry, index): Context => {
      const ctx: Context = {
        ownership,
        processes,
        entry,
        options: effective,
        common,
        git: scopedGit(git, entry.path, targets[index], remainingTimeout),
        program,
        target: targets[index],
        sharedTarget: shared[index] === true,
        candidate: identities[index]?.candidate,
        identityNext: identities[index]?.next ?? gitRepo + " worktree list --porcelain",
        registeredPaths,
        gitRepo,
        retry: effectiveRetry,
        ...(mountTable === undefined ? {} : { mountTable }),
        ...(options.containersConfig === "none"
          ? { containerInspection: "skipped-by-config" as const }
          : {}),
      };
      return ctx;
    });
    activeContexts = contexts;

    let decisions: Map<Context, EligibilityDecision>;
    if (monotonic() >= deadlineMs) {
      decisions = new Map(
        contexts.map((context) => [
          context,
          {
            verdict: "keep",
            reason: "inspection-timeout",
            next: hasUserinfo(effectiveRetry) ? "swarmready help worktree" : effectiveRetry,
          },
        ]),
      );
    } else {
      try {
        decisions = await gateVerdicts(contexts);
      } catch (error) {
        const reason =
          error instanceof StalledWitnessError ? "inspection-timeout" : "inspection-incomplete";
        decisions = new Map(
          contexts.map((context) => [
            context,
            {
              verdict: "keep",
              reason,
              next: hasUserinfo(effectiveRetry) ? "swarmready help worktree" : effectiveRetry,
            },
          ]),
        );
      }
    }

    // On Linux, if no mountinfo snapshot could be captured, fail closed on any passing candidate.
    if (process.platform === "linux" && mountTable === undefined) {
      for (const context of contexts) {
        if (decisions.get(context)?.verdict === "pass") {
          const retryNext = options.singlePathRetry?.(context) ?? context.retry;
          decisions.set(context, {
            verdict: "keep",
            reason: "unknown-checkout-process",
            next: hasUserinfo(retryNext) ? "swarmready help worktree" : retryNext,
          });
        }
      }
    }

    // If local monotonic deadline expired during gate evaluation, downgrade any
    // pass to inspection-timeout -> R.
    if (monotonic() >= deadlineMs) {
      for (const context of contexts) {
        if (decisions.get(context)?.verdict === "pass") {
          const retryNext = options.singlePathRetry?.(context) ?? context.retry;
          decisions.set(context, {
            verdict: "keep",
            reason: "inspection-timeout",
            next: hasUserinfo(retryNext) ? "swarmready help worktree" : retryNext,
          });
        }
      }
    }

    let peerGitBaseline: PeerGitBaseline | undefined;
    if (
      options.capturePeerGitBaseline === true &&
      contexts.some((context) => decisions.get(context)?.verdict === "pass")
    ) {
      const cap = remainingTimeout();
      if (cap <= 0) {
        for (const context of contexts) {
          if (decisions.get(context)?.verdict === "pass") {
            const retryNext = options.singlePathRetry?.(context) ?? context.retry;
            decisions.set(context, {
              verdict: "keep",
              reason: "inspection-timeout",
              next: hasUserinfo(retryNext) ? "swarmready help worktree" : retryNext,
            });
          }
        }
      } else {
        const rawPaths = entries.map((entry) => latin1PathBytes(entry.raw));
        const peerEntries = await peerGitSnapshot(rawPaths, cap);
        peerGitBaseline = { rawPaths, entries: peerEntries };
      }
    }

    const candidates: CandidateEligibility[] = contexts.map((context) => {
      context.processScanObservedAt = processScanObservedAt;
      const decision = decisions.get(context) ?? {
        verdict: "keep",
        reason: "inspection-incomplete",
        next: hasUserinfo(effectiveRetry) ? "swarmready help worktree" : effectiveRetry,
      };
      return {
        entry: context.entry,
        target: context.target,
        admin: context.admin ?? context.candidate?.admin,
        context,
        decision,
      };
    });

    return {
      common,
      cwd,
      entries,
      ownership,
      mountTable,
      processScanObservedAt,
      ...(peerGitBaseline === undefined ? {} : { peerGitBaseline }),
      candidates,
    };
  });
}
