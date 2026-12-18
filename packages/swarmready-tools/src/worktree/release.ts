import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
  admissionTimeoutDiagnostic,
  AdmissionUnavailableError,
  defaultAdmitBudgetMs,
  resourcePoolAdmissionKey,
  type LinuxAdmissionLockProvider,
} from "./admission.ts";
import { programPath, type ResolvedProgram } from "./git-program.ts";
import { superviseMutator } from "./git.ts";
import {
  defaultJournalDir,
  ensureRepoJournalDirectory,
  hashPathBytes,
  utf8PathBytes,
} from "./journal.ts";
import { closeOnExec, currentUid, type DirectoryCheckOptions } from "./lock-dir.ts";
import type { AdmissionHold } from "./platform.ts";
import { readUserRetireConfig } from "./user-config.ts";

// Default monotonic release budget per candidate (D_release = 30,000 ms).
export const defaultReleaseBudgetMs = 30_000;
const receiptMaxBytes = 1 << 20;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface ReleaseStep {
  readonly id: string;
  readonly ownerTarget?: string;
  readonly poolKey?: string;
  readonly preserveByPolicy?: boolean;
  readonly program?: ResolvedProgram;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stepTimeoutMs?: number;
}

export interface ClosePlan {
  readonly ownerTarget: string;
  readonly steps: readonly ReleaseStep[];
}

// Bind each step's resolved program path (not the empty opaque brand `{}`) into
// the close-plan hash so swapping `step.program` always invalidates the digest.
export function serializeClosePlan(plan: ClosePlan): string {
  return JSON.stringify({
    ownerTarget: plan.ownerTarget,
    steps: plan.steps.map((step) => ({
      ...step,
      ...(step.program === undefined ? {} : { program: programPath(step.program) }),
    })),
  });
}

export function computeClosePlanSha256(plan: ClosePlan): string {
  return createHash("sha256").update(serializeClosePlan(plan)).digest("hex");
}

export interface ValidationChildPlan {
  readonly target: string;
  readonly admin: string;
  readonly common: string;
  readonly retireChild: () => Promise<
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly reason: string;
        readonly next: string;
        readonly mutated?: boolean;
      }
  >;
}

export type StepReceiptStatus = "completed" | "blocked" | "preserved by policy";

export interface StepReceipt {
  readonly id: string;
  readonly status: StepReceiptStatus;
  readonly updatedAt: string;
  readonly detail?: string;
}

interface ReleaseReceiptFile {
  readonly schema: 1;
  readonly attemptId: string;
  readonly targetHash: string;
  readonly planSha256: string;
  readonly steps: StepReceipt[];
}

export interface ExecuteReleaseOptions {
  readonly common: string;
  readonly target: string;
  readonly admin: string;
  readonly admission: LinuxAdmissionLockProvider;
  readonly hold: AdmissionHold;
  readonly journalDir?: string;
  readonly journalDirCheck?: DirectoryCheckOptions;
  readonly userConfigPath?: string;
  readonly preferenceCommand?: string;
  readonly automatic?: boolean;
  readonly recordDir?: string;
  readonly recordInspectCommand?: string;
  // Ignored for WL-unsafe-record-entry: symlinks/FIFOs never allow an override.
  readonly allowDiscardOverride?: boolean;
  readonly attemptId?: string;
  readonly plan?: ClosePlan;
  readonly expectedPlanSha256?: string;
  readonly validationChildren?: readonly ValidationChildPlan[];
  readonly recheckParentAfterChildren?: () => Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly next: string }
  >;
  readonly verifyLiveOwnership?: () => Promise<boolean>;
  readonly onStepStart?: (stepId: string) => void;
  readonly releaseBudgetMs?: number;
  readonly admitBudgetMs?: number;
  readonly monotonic?: () => number;
  readonly now?: () => number;
  readonly groupAlive?: (pgid: number) => boolean;
  readonly retryCommand: string;
  readonly resourceRetryCommand: string;
  readonly recoveryCommand: string;
}

export type ExecuteReleaseResult =
  | {
      readonly ok: true;
      readonly releasedAt: number;
      readonly mutated: boolean;
      readonly receiptPath: string | undefined;
      readonly receipts: readonly StepReceipt[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly next: string;
      readonly mutated: boolean;
      readonly batchHalted?: boolean;
      readonly diagnostic?: string;
      readonly detail?: string;
      readonly receiptPath?: string;
      readonly receipts: readonly StepReceipt[];
    };

// Step 4.3 (WL-unsafe-record-entry): walk checkout-owned record directory
// without following symlinks; reject any symlink, FIFO, socket, or special file
// with zero override (even when discard confirmation was supplied).
function walkRecordDirSafe(
  rootDir: string,
  monotonic: () => number,
  deadlineMs: number,
): { readonly ok: true } | { readonly ok: false; readonly detail: string } {
  const stack = [rootDir];
  while (stack.length > 0) {
    if (monotonic() >= deadlineMs) return { ok: false, detail: "record directory walk timed out" };
    const dir = stack.pop();
    if (dir === undefined) break;
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(dir);
    } catch (error) {
      return {
        ok: false,
        detail:
          "cannot lstat record directory: " + ((error as NodeJS.ErrnoException).code ?? "error"),
      };
    }
    if (!stat.isDirectory() || stat.isSymbolicLink())
      return { ok: false, detail: "record directory entry is not a real directory" };
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch (error) {
      return {
        ok: false,
        detail:
          "cannot read record directory: " + ((error as NodeJS.ErrnoException).code ?? "error"),
      };
    }
    for (const name of entries) {
      if (monotonic() >= deadlineMs)
        return { ok: false, detail: "record directory walk timed out" };
      const full = join(dir, name);
      let child: ReturnType<typeof lstatSync>;
      try {
        child = lstatSync(full);
      } catch (error) {
        return {
          ok: false,
          detail:
            "cannot lstat record entry: " + ((error as NodeJS.ErrnoException).code ?? "error"),
        };
      }
      if (child.isSymbolicLink())
        return { ok: false, detail: "symlink in record directory: " + name };
      if (child.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!child.isFile())
        return { ok: false, detail: "non-regular entry in record directory: " + name };
    }
  }
  return { ok: true };
}

function readExistingReceipts(
  receiptPath: string,
  expectedPlanSha256: string,
  expectedAttemptId: string,
): StepReceipt[] | undefined {
  let listed: ReturnType<typeof lstatSync>;
  try {
    listed = lstatSync(receiptPath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return undefined;
  }
  const rawUid = currentUid();
  if (rawUid === undefined) return undefined;
  const uid = BigInt(rawUid);
  if (
    !listed.isFile() ||
    listed.isSymbolicLink() ||
    listed.uid !== uid ||
    (listed.mode & 0o177n) !== 0n ||
    listed.size > BigInt(receiptMaxBytes)
  )
    return undefined;
  let fd: number;
  try {
    fd = openSync(
      receiptPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | closeOnExec,
    );
  } catch {
    return undefined;
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== listed.dev ||
      opened.ino !== listed.ino ||
      opened.uid !== uid ||
      opened.nlink !== 1n
    )
      return undefined;
    const buf = Buffer.alloc(receiptMaxBytes + 1);
    let len = 0;
    for (;;) {
      const n = readSync(fd, buf, len, buf.length - len, null);
      if (n === 0) break;
      len += n;
      if (len > receiptMaxBytes) return undefined;
    }
    const parsed = JSON.parse(utf8.decode(buf.subarray(0, len))) as Record<string, unknown>;
    if (
      parsed.schema !== 1 ||
      parsed.attemptId !== expectedAttemptId ||
      parsed.planSha256 !== expectedPlanSha256 ||
      !Array.isArray(parsed.steps)
    )
      return undefined;
    const steps: StepReceipt[] = [];
    for (const rawItem of parsed.steps) {
      if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      if (
        typeof item.id === "string" &&
        (item.status === "completed" ||
          item.status === "blocked" ||
          item.status === "preserved by policy") &&
        typeof item.updatedAt === "string"
      ) {
        steps.push({
          id: item.id,
          status: item.status,
          updatedAt: item.updatedAt,
          ...(typeof item.detail === "string" ? { detail: item.detail } : {}),
        });
      }
    }
    return steps;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

function writeReceiptAtomic(
  repoJournalDir: string,
  receiptPath: string,
  payload: ReleaseReceiptFile,
): boolean {
  const tempPath = join(
    repoJournalDir,
    ".tmp-release-" + process.pid + "-" + randomUUID() + ".json",
  );
  let fd: number | undefined;
  try {
    fd = openSync(
      tempPath,
      constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        constants.O_NOFOLLOW |
        closeOnExec,
      0o600,
    );
    writeFileSync(fd, JSON.stringify(payload) + "\n", "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tempPath, receiptPath);
    const dirFd = openSync(
      repoJournalDir,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | closeOnExec,
    );
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
    return true;
  } catch {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error during rollback.
      }
    }
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore cleanup error.
    }
    return false;
  }
}

// Step 4: release verified resources and validation children under admission
// within D_release per candidate.
export async function executeResourceRelease(
  options: ExecuteReleaseOptions,
): Promise<ExecuteReleaseResult> {
  const monotonic = options.monotonic ?? (() => performance.now());
  const now = options.now ?? Date.now;
  const releaseBudgetMs = options.releaseBudgetMs ?? defaultReleaseBudgetMs;
  const admitBudgetMs = options.admitBudgetMs ?? defaultAdmitBudgetMs;
  const deadlineMs = monotonic() + releaseBudgetMs;
  const commonBytes = utf8PathBytes(options.common);
  const targetBytes = utf8PathBytes(options.target);
  const targetHash = hashPathBytes(targetBytes);
  let mutated = false;
  const receipts: StepReceipt[] = [];

  // Step 4.1: Pre-release rechecks (F9 user pref + global auto switch, F12 verifyHeld).
  const pref = await readUserRetireConfig({
    ...(options.userConfigPath === undefined ? {} : { configPath: options.userConfigPath }),
    ...(options.preferenceCommand === undefined
      ? {}
      : { preferenceCommand: options.preferenceCommand }),
    excludedRoots: [options.target, options.admin, options.common],
  });
  if (pref.status === "disabled") {
    return { ok: false, reason: pref.reason, next: pref.next, mutated, receipts };
  }
  if (pref.status === "unknown") {
    return {
      ok: false,
      reason: pref.reason,
      next: pref.next,
      mutated,
      detail: pref.detail,
      receipts,
    };
  }
  if (options.automatic === true) {
    if (pref.autoRetireEnabled === false) {
      return {
        ok: false,
        reason: "automatic-retirement-opt-out",
        next: options.retryCommand,
        mutated,
        receipts,
      };
    }
    if (pref.autoRetireEnabled !== true) {
      return {
        ok: false,
        reason: "unverified-policy",
        next: "swarmready help worktree",
        mutated,
        receipts,
      };
    }
  }
  if (!(await options.admission.verifyHeld(options.hold))) {
    return {
      ok: false,
      reason: "admission-lost",
      next: options.retryCommand,
      mutated,
      receipts,
    };
  }

  // Validate Step 4.2 validation-child descriptors BEFORE any journal write or mutation (F3).
  const children = options.validationChildren ?? [];
  for (const child of children) {
    if (child.common !== options.common || !child.target.startsWith(options.target + "/")) {
      return {
        ok: false,
        reason: "nested-repository",
        next: options.retryCommand,
        mutated,
        detail: "validation child is not a linked worktree sharing parent common dir",
        receipts,
      };
    }
  }

  // Step 4.3: Owner record directory safety (WL-unsafe-record-entry — zero override).
  if (options.recordDir !== undefined) {
    const walk = walkRecordDirSafe(options.recordDir, monotonic, deadlineMs);
    if (!walk.ok) {
      return {
        ok: false,
        reason: "unsafe-record-entry",
        next: options.recordInspectCommand ?? "ls -la " + options.recordDir,
        mutated,
        detail: walk.detail,
        receipts,
      };
    }
  }

  // No close plan and no validation children: pass release barrier succeeds cleanly.
  if (options.plan === undefined && children.length === 0) {
    return { ok: true, releasedAt: now(), mutated, receiptPath: undefined, receipts };
  }

  // Verify close-plan SHA-256 digest (binding resolved program paths) & ownership scope
  // BEFORE any journal write or validation-child retirement (WL-release-plan).
  let actualPlanSha: string;
  if (options.plan !== undefined) {
    try {
      actualPlanSha = computeClosePlanSha256(options.plan);
    } catch {
      return {
        ok: false,
        reason: "release-plan-invalid",
        next: options.resourceRetryCommand,
        mutated,
        detail: "close-plan step contains an invalid program handle",
        receipts,
      };
    }
    if (
      options.expectedPlanSha256 === undefined ||
      options.expectedPlanSha256 !== actualPlanSha ||
      options.plan.ownerTarget !== options.target
    ) {
      return {
        ok: false,
        reason: "release-plan-invalid",
        next: options.resourceRetryCommand,
        mutated,
        detail: "close-plan digest or owner target mismatch",
        receipts,
      };
    }
    for (const step of options.plan.steps) {
      if (step.ownerTarget === undefined || step.ownerTarget === "") {
        return {
          ok: false,
          reason: "resource-ownership-unknown",
          next: options.resourceRetryCommand,
          mutated,
          detail: "missing owner scope for step " + step.id,
          receipts,
        };
      }
      if (step.ownerTarget !== options.target) {
        return {
          ok: false,
          reason: "release-plan-invalid",
          next: options.resourceRetryCommand,
          mutated,
          detail: "foreign owner target for step " + step.id,
          receipts,
        };
      }
      if (step.preserveByPolicy !== true && step.program === undefined) {
        return {
          ok: false,
          reason: "release-plan-invalid",
          next: options.resourceRetryCommand,
          mutated,
          detail: "missing release hook program for step " + step.id,
          receipts,
        };
      }
    }
  } else {
    actualPlanSha = createHash("sha256")
      .update(
        JSON.stringify({
          ownerTarget: options.target,
          validationChildren: children.map((c) => ({ target: c.target, admin: c.admin })),
        }),
      )
      .digest("hex");
  }

  // Step 4.4a: Validate journal directory and persist initial attempt/plan receipt
  // outside target & admin BEFORE retiring any validation child or running any hook.
  const journalBase = options.journalDir ?? defaultJournalDir();
  if (journalBase === undefined) {
    return {
      ok: false,
      reason: "record-failed",
      next: options.recoveryCommand,
      mutated,
      batchHalted: true,
      detail: "journal directory unavailable",
      receipts,
    };
  }
  const dirCheck: DirectoryCheckOptions = {
    ...options.journalDirCheck,
    excluded: [...(options.journalDirCheck?.excluded ?? []), options.target, options.admin],
  };
  const repoJournalDir = ensureRepoJournalDirectory(journalBase, commonBytes, dirCheck);
  if (!repoJournalDir.ok) {
    return {
      ok: false,
      reason: "record-failed",
      next: options.recoveryCommand,
      mutated,
      batchHalted: true,
      detail: repoJournalDir.detail,
      receipts,
    };
  }
  const attemptId = options.attemptId ?? randomUUID();
  const receiptPath = join(
    repoJournalDir.canonical,
    "release-" + targetHash + "-" + attemptId + ".json",
  );
  const prior = readExistingReceipts(receiptPath, actualPlanSha, attemptId);
  if (prior === undefined) {
    return {
      ok: false,
      reason: "record-failed",
      next: options.recoveryCommand,
      mutated,
      batchHalted: true,
      detail: "existing release receipt is unreadable or corrupt",
      receiptPath,
      receipts,
    };
  }
  const priorById = new Map<string, StepReceipt>();
  for (const item of prior) {
    priorById.set(item.id, item);
    receipts.push(item);
  }
  const upsertReceipt = (entry: StepReceipt): boolean => {
    const idx = receipts.findIndex((r) => r.id === entry.id);
    if (idx >= 0) receipts[idx] = entry;
    else receipts.push(entry);
    return writeReceiptAtomic(repoJournalDir.canonical, receiptPath, {
      schema: 1,
      attemptId,
      targetHash,
      planSha256: actualPlanSha,
      steps: receipts,
    });
  };

  if (
    !writeReceiptAtomic(repoJournalDir.canonical, receiptPath, {
      schema: 1,
      attemptId,
      targetHash,
      planSha256: actualPlanSha,
      steps: receipts,
    })
  ) {
    return {
      ok: false,
      reason: "record-failed",
      next: options.recoveryCommand,
      mutated,
      batchHalted: true,
      detail: "failed to persist initial release receipt",
      receiptPath,
      receipts,
    };
  }

  // Step 4.2 execution: Validation children first (F3, WL-validation-children),
  // now safely preceded by durable journal validation and initial record persistence.
  if (children.length > 0) {
    for (const child of children) {
      if (monotonic() >= deadlineMs) {
        return {
          ok: false,
          reason: "release-failed",
          next: options.resourceRetryCommand,
          mutated,
          detail: "validation child retirement exceeded D_release",
          receiptPath,
          receipts,
        };
      }
      const childRes = await child.retireChild();
      if (childRes.ok) {
        mutated = true;
      } else {
        if (childRes.mutated === true) mutated = true;
        return {
          ok: false,
          reason: childRes.reason,
          next: childRes.next,
          mutated,
          receiptPath,
          receipts,
        };
      }
    }
    if (options.recheckParentAfterChildren !== undefined) {
      const recheck = await options.recheckParentAfterChildren();
      if (!recheck.ok) {
        return {
          ok: false,
          reason: recheck.reason,
          next: recheck.next,
          mutated,
          receiptPath,
          receipts,
        };
      }
    }
  }

  if (options.plan === undefined) {
    return { ok: true, releasedAt: now(), mutated, receiptPath, receipts };
  }

  for (const step of options.plan.steps) {
    const existing = priorById.get(step.id);
    if (existing?.status === "completed" || existing?.status === "preserved by policy") continue;

    // Recheck admission, live ownership, and deadline before each outstanding step.
    if (!(await options.admission.verifyHeld(options.hold))) {
      return {
        ok: false,
        reason: "admission-lost",
        next: options.retryCommand,
        mutated,
        receiptPath,
        receipts,
      };
    }
    if (options.verifyLiveOwnership !== undefined && !(await options.verifyLiveOwnership())) {
      return {
        ok: false,
        reason: "resource-ownership-unknown",
        next: options.resourceRetryCommand,
        mutated,
        receiptPath,
        receipts,
      };
    }
    const remainingMs = Math.floor(deadlineMs - monotonic());
    if (remainingMs <= 0) {
      upsertReceipt({
        id: step.id,
        status: "blocked",
        updatedAt: new Date(now()).toISOString(),
        detail: "D_release deadline exceeded",
      });
      return {
        ok: false,
        reason: "release-failed",
        next: options.resourceRetryCommand,
        mutated,
        receiptPath,
        receipts,
      };
    }

    if (step.preserveByPolicy === true) {
      if (
        !upsertReceipt({
          id: step.id,
          status: "preserved by policy",
          updatedAt: new Date(now()).toISOString(),
        })
      ) {
        return {
          ok: false,
          reason: "record-failed",
          next: options.recoveryCommand,
          mutated,
          batchHalted: true,
          receiptPath,
          receipts,
        };
      }
      continue;
    }

    // Acquire rank-2 resource-pool lock (EX) strictly after rank 0 & rank 1 (O14).
    let poolHold: AdmissionHold | undefined;
    if (step.poolKey !== undefined) {
      const poolKey = resourcePoolAdmissionKey(commonBytes, step.poolKey);
      const poolDeadline = Math.min(deadlineMs, monotonic() + admitBudgetMs);
      try {
        poolHold = await options.admission.acquire([poolKey], "exclusive", poolDeadline);
      } catch (error) {
        if (error instanceof AdmissionUnavailableError) {
          return {
            ok: false,
            reason: "admission-unavailable",
            next: error.next,
            mutated,
            detail: error.message,
            receiptPath,
            receipts,
          };
        }
        return {
          ok: false,
          reason: "release-failed",
          next: options.resourceRetryCommand,
          mutated,
          detail: error instanceof Error ? error.message : String(error),
          receiptPath,
          receipts,
        };
      }
      if (poolHold === undefined) {
        const lockDir = options.admission.lockDir ?? "";
        const diagnostic = admissionTimeoutDiagnostic(lockDir, [poolKey]);
        return {
          ok: false,
          reason: "admission-timeout",
          next: options.retryCommand,
          mutated,
          diagnostic,
          receiptPath,
          receipts,
        };
      }
    }

    try {
      const program = step.program;
      if (program === undefined) {
        return {
          ok: false,
          reason: "release-plan-invalid",
          next: options.resourceRetryCommand,
          mutated,
          receiptPath,
          receipts,
        };
      }
      options.onStepStart?.(step.id);
      const stepCap =
        step.stepTimeoutMs === undefined ? remainingMs : Math.min(step.stepTimeoutMs, remainingMs);
      const lockFds = options.admission.mutatorFds(options.hold);
      mutated = true;
      const result = await superviseMutator(program, [...(step.args ?? [])], {
        cwd: step.cwd ?? options.common,
        env: step.env ?? { LC_ALL: "C", PATH: process.env.PATH ?? "/usr/bin:/bin" },
        lockFds,
        timeoutMs: Math.max(1, stepCap),
        ...(options.groupAlive === undefined ? {} : { groupAlive: options.groupAlive }),
      });
      if (!result.ok) {
        upsertReceipt({
          id: step.id,
          status: "blocked",
          updatedAt: new Date(now()).toISOString(),
          detail: result.timedOut
            ? "step timed out"
            : "exit=" + String(result.exitCode) + " signal=" + String(result.signal),
        });
        return {
          ok: false,
          reason: "release-failed",
          next: options.resourceRetryCommand,
          mutated: true,
          ...(result.groupSurvived ? { batchHalted: true } : {}),
          ...(result.stderrTail !== "" ? { detail: result.stderrTail } : {}),
          receiptPath,
          receipts,
        };
      }
      if (
        !upsertReceipt({
          id: step.id,
          status: "completed",
          updatedAt: new Date(now()).toISOString(),
        })
      ) {
        return {
          ok: false,
          reason: "record-failed",
          next: options.recoveryCommand,
          mutated: true,
          batchHalted: true,
          receiptPath,
          receipts,
        };
      }
    } finally {
      if (poolHold !== undefined) await options.admission.release(poolHold);
    }
  }

  return { ok: true, releasedAt: now(), mutated, receiptPath, receipts };
}
