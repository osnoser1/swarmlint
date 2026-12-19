import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  type BigIntStats,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { shellQuote } from "../shared/output.ts";
import type { LinuxAdmissionLockProvider } from "./admission.ts";
import { gitProgramPath, type GitProgram } from "./git-program.ts";
import { inspectGit, superviseMutator, type PathStatResult } from "./git.ts";
import {
  builtInRecoveryCommand,
  commitTerminalRecord,
  defaultJournalDir,
  dispatchRecordPath,
  displayPathBytes,
  hexToPathBytes,
  utf8PathBytes,
  type DispatchRecord,
  type RecoveryBranchKey,
} from "./journal.ts";
import { closeOnExec, type DirectoryCheckOptions } from "./lock-dir.ts";
import type { Table } from "./mounts.ts";
import type { AdmissionHold } from "./platform.ts";
import type { LinuxProcessMountProvider } from "./process-mount.ts";
import { classifyDispatchState } from "./recovery.ts";
import { registrations } from "./registrations.ts";
import { hasUserinfo } from "./remote-url.ts";
import { defaultCommitBudgetMs } from "./revalidation.ts";
import type { Step7LaunchPayload } from "./seal.ts";

export const defaultPostBudgetMs = 2000;

const utf8Fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const forbiddenRemoveTokens = new Set(["--force", "-f", "prune", "branch", "-D", "-d", "rm"]);

export interface RemoveCandidateOptions {
  readonly repo: string;
  readonly common: string;
  readonly program: GitProgram;
  readonly payload: Step7LaunchPayload;
  readonly dispatchRecord: DispatchRecord;
  readonly baselineMountTable: Table;
  readonly admission: LinuxAdmissionLockProvider;
  readonly hold: AdmissionHold;
  readonly processMount: LinuxProcessMountProvider;
  readonly journalDir?: string;
  readonly journalDirCheck?: DirectoryCheckOptions;
  readonly commitBudgetMs?: number;
  readonly postBudgetMs?: number;
  readonly retryCommand: string;
  readonly recoveryCommand?: string;
  readonly listCommand?: string;
  readonly now?: () => number;
  readonly monotonic?: () => number;
  readonly groupAlive?: (pgid: number) => boolean;
  readonly graceMs?: number;
  readonly lstatPath?: (path: string) => PathStatResult;
  readonly onEvent?: (event: string) => void;
}

export type RemoveCandidateResult =
  | {
      readonly ok: true;
      readonly verdict: "retired";
      readonly reason: "retired";
      readonly next: string;
      readonly exitCode: 0;
      readonly mutated: true;
      readonly completedPath: string;
    }
  | {
      readonly ok: false;
      readonly verdict: "keep";
      readonly reason: "remove-failed" | "record-failed";
      readonly next: string;
      readonly exitCode: 1;
      readonly mutated: boolean;
      readonly batchHalted?: true;
      readonly branch?: 1 | 2 | 3 | 4 | "superseded";
      readonly detail: string;
    };

function defaultLstatPath(filePath: string): PathStatResult {
  let st: BigIntStats;
  try {
    st = lstatSync(filePath, { bigint: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    if (code === "ENOENT") return { status: "missing" };
    return { status: "error", code };
  }
  const kind = st.isDirectory()
    ? "dir"
    : st.isFile()
      ? "file"
      : st.isSymbolicLink()
        ? "symlink"
        : "other";
  return {
    status: "present",
    kind,
    dev: String(st.dev),
    ino: String(st.ino),
    birthtimeNs: String(st.birthtimeNs),
  };
}

function readGitPointerMatchesAdmin(target: string, expectedAdmin: string): boolean {
  const gitFile = join(target, ".git");
  let fd: number;
  try {
    fd = openSync(
      gitFile,
      constants.O_RDONLY |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK |
        (process.platform === "linux" ? closeOnExec : 0),
    );
  } catch {
    return false;
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.size <= 0n || st.size > 65536n) return false;
    const size = Number(st.size);
    const buf = Buffer.alloc(size + 1);
    let len = 0;
    for (;;) {
      const n = readSync(fd, buf, len, buf.length - len, null);
      if (n === 0) break;
      len += n;
      if (len > size) return false;
    }
    const text = utf8Fatal.decode(buf.subarray(0, len)).replace(/\r?\n$/u, "");
    if (!text.startsWith("gitdir: ")) return false;
    const dest = text.slice(8);
    if (dest === "" || dest.includes("\0")) return false;
    const resolved = isAbsolute(dest) ? resolve(dest) : resolve(target, dest);
    return resolved === expectedAdmin;
  } catch {
    return false;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error.
    }
  }
}

function validateStep7Payload(
  payload: Step7LaunchPayload,
  common: string,
  dispatch: DispatchRecord,
): string | undefined {
  if (payload.cwd !== common) return "Step 7 payload cwd does not match canonical common dir.";
  if (payload.lockFds.length < 2)
    return "Step 7 payload must carry candidate [pathLockFd, adminLockFd].";
  const targetBytes = hexToPathBytes(dispatch.canonicalTargetHex);
  const adminBytes = hexToPathBytes(dispatch.canonicalAdminHex);
  if (
    targetBytes === undefined ||
    adminBytes === undefined ||
    !targetBytes.equals(utf8PathBytes(payload.canonicalTarget)) ||
    !adminBytes.equals(utf8PathBytes(payload.canonicalAdmin))
  )
    return "Step 7 payload paths do not match dispatch record.";
  const dashDash = payload.argv.indexOf("--");
  if (
    dashDash < 2 ||
    payload.argv.length !== dashDash + 2 ||
    payload.argv[dashDash + 1] !== payload.canonicalTarget ||
    payload.argv[dashDash - 2] !== "worktree" ||
    payload.argv[dashDash - 1] !== "remove"
  )
    return "Step 7 argv must invoke unforced 'worktree remove -- <canonical-target>'.";
  const gitDirFlag = "--git-dir=" + common;
  let sawGitDir = false;
  for (let i = 0; i < dashDash - 2; i++) {
    const token = payload.argv[i];
    if (token === undefined) continue;
    if (token === gitDirFlag) sawGitDir = true;
    if (forbiddenRemoveTokens.has(token))
      return "Step 7 argv contains forbidden removal flag/subcommand: " + token;
  }
  if (!sawGitDir) return "Step 7 argv must pass --git-dir=<canonical-common>.";
  return undefined;
}

function branchKeyFor(branch: 1 | 2 | 3 | 4 | "superseded"): RecoveryBranchKey {
  if (branch === 1) return "branch1";
  if (branch === 2) return "branch2";
  if (branch === 3) return "branch3";
  if (branch === 4) return "branch4";
  return "superseded";
}

// Step 7 executor (design v5 §7.1–7.3, B13, B14, F19, F29 7.3, F31):
// Launches unforced `git -C <common> --git-dir=<common> ... worktree remove -- <target>`
// under Node superviseMutator, enforces F19 surviving-mutator batch halt without LOCK_UN,
// runs post-Git mountinfo diff #6 (B14) after worktree list and immediately before in-process
// lstat (F29 7.3), classifies failures via B13, and commits durable `completed` BEFORE
// releasing candidate admission locks in reverse order.
export async function removeCandidate(
  options: RemoveCandidateOptions,
): Promise<RemoveCandidateResult> {
  const now = options.now ?? Date.now;
  const monotonic = options.monotonic ?? (() => performance.now());
  const commitBudgetMs = options.commitBudgetMs ?? defaultCommitBudgetMs;
  const postBudgetMs = options.postBudgetMs ?? defaultPostBudgetMs;
  const lstatPath = options.lstatPath ?? defaultLstatPath;
  const { payload, dispatchRecord } = options;

  const commonBytes = utf8PathBytes(options.common);
  const canonicalTargetBytes = utf8PathBytes(payload.canonicalTarget);
  const rawTargetBytes = hexToPathBytes(dispatchRecord.rawTargetHex) ?? canonicalTargetBytes;
  const rawTargetLatin1 = rawTargetBytes.toString("latin1");
  const journalBase = options.journalDir ?? defaultJournalDir();
  const dispatchPath =
    journalBase !== undefined
      ? dispatchRecordPath(journalBase, commonBytes, canonicalTargetBytes)
      : payload.canonicalTarget;

  const rawListNext =
    options.listCommand ?? "git -C " + shellQuote(options.repo) + " worktree list --porcelain";
  const safeListNext = hasUserinfo(rawListNext) ? "swarmready help worktree" : rawListNext;
  const safeRetryNext = hasUserinfo(options.retryCommand)
    ? "swarmready help worktree"
    : options.retryCommand;
  const targetDisplay = displayPathBytes(canonicalTargetBytes);
  const recoveryNext = (branch: RecoveryBranchKey): string =>
    builtInRecoveryCommand({
      journalPath: dispatchPath,
      branch,
      ...(targetDisplay.valid
        ? { targetPath: targetDisplay.display, targetUtf8Valid: true }
        : { targetUtf8Valid: false }),
      ...(options.recoveryCommand === undefined ? {} : { configuredH: options.recoveryCommand }),
    });
  const journalDirCheck: DirectoryCheckOptions = {
    ...options.journalDirCheck,
    excluded: [
      ...(options.journalDirCheck?.excluded ?? []),
      payload.canonicalTarget,
      payload.canonicalAdmin,
    ],
  };

  // Pure in-memory pre-spawn guards (zero I/O between Step 6.5 diff #5 and Step 7 spawn).
  try {
    gitProgramPath(options.program);
  } catch (error) {
    if (journalBase !== undefined) {
      commitTerminalRecord(
        journalBase,
        dispatchRecord,
        "aborted",
        "Rejected inactive or non-Git handle before Step 7 spawn.",
        { resolvedAt: new Date(now()).toISOString(), dirCheck: journalDirCheck },
      );
    }
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: safeRetryNext,
      exitCode: 1,
      mutated: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const payloadProblem = validateStep7Payload(payload, options.common, dispatchRecord);
  if (payloadProblem !== undefined) {
    if (journalBase !== undefined) {
      commitTerminalRecord(journalBase, dispatchRecord, "aborted", payloadProblem, {
        resolvedAt: new Date(now()).toISOString(),
        dirCheck: journalDirCheck,
      });
    }
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: safeRetryNext,
      exitCode: 1,
      mutated: false,
      detail: payloadProblem,
    };
  }

  // Step 7.1: Launch unforced `git worktree remove` under superviseMutator.
  const commitDeadline = monotonic() + commitBudgetMs;
  options.onEvent?.("mutator:spawn");
  const mutResult = await superviseMutator(options.program, [...payload.argv], {
    cwd: payload.cwd,
    env: payload.env,
    lockFds: payload.lockFds,
    timeoutMs: commitBudgetMs,
    ...(options.groupAlive === undefined ? {} : { groupAlive: options.groupAlive }),
    ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
  });
  const exitedBeforeCommitDeadline = monotonic() < commitDeadline;

  // Step 7.2 (F19): Surviving mutator group after SIGKILL.
  // Close parent's copies of candidate lock FDs WITHOUT LOCK_UN so the surviving
  // process keeps flock(2) held, retain remove-dispatched, and halt remaining batch.
  if (mutResult.groupSurvived) {
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: recoveryNext("branch4"),
      exitCode: 1,
      mutated: true,
      batchHalted: true,
      branch: 4,
      detail:
        "Mutator process group survived SIGKILL (F19); locks left held by survivor and batch halted.",
    };
  }

  // Confirmed dead mutator group. Start D_post budget for verification/classification.
  const postDeadline = monotonic() + postBudgetMs;
  const remainingPost = (): number => Math.floor(postDeadline - monotonic());

  const runPostWorktreeList = async (): Promise<
    | { readonly ok: true; readonly registered: boolean }
    | { readonly ok: false; readonly detail: string }
  > => {
    const cap = remainingPost();
    if (cap <= 0) return { ok: false, detail: "D_post expired before worktree list" };
    options.onEvent?.("post:worktree-list");
    try {
      const rawList = await inspectGit(
        options.program,
        options.common,
        ["--git-dir=" + options.common, "worktree", "list", "--porcelain", "-z"],
        undefined,
        cap,
      );
      if (monotonic() >= postDeadline)
        return { ok: false, detail: "D_post expired during worktree list" };
      const entries = registrations(rawList);
      const registered = entries.some(
        (e) => e.raw === rawTargetLatin1 || e.path === payload.canonicalTarget,
      );
      return { ok: true, registered };
    } catch (error) {
      return {
        ok: false,
        detail:
          "Post-removal worktree list failed: " +
          (error instanceof Error ? error.message : String(error)),
      };
    }
  };

  // B14 + F29 7.3: post-Git mountinfo diff #6 runs AFTER worktree list and
  // IMMEDIATELY BEFORE any in-process lstat.
  const runPostDiff6 = ():
    | { readonly ok: true }
    | { readonly ok: false; readonly detail: string } => {
    if (monotonic() >= postDeadline) return { ok: false, detail: "D_post expired before diff #6" };
    options.onEvent?.("post:diff6");
    let afterTable: Table;
    try {
      afterTable = options.processMount.readMountSnapshot();
    } catch (error) {
      return {
        ok: false,
        detail:
          "Post-removal mountinfo unreadable: " +
          (error instanceof Error ? error.message : String(error)),
      };
    }
    const diff = options.processMount.diffDetailed(
      options.baselineMountTable,
      afterTable,
      { target: payload.canonicalTarget, admin: payload.canonicalAdmin },
      "post-git",
    );
    if (diff.status !== "unchanged") {
      return {
        ok: false,
        detail:
          diff.status === "nested-mount"
            ? "Nested mount detected at diff #6: " + diff.mountpoint
            : "Mount changed at diff #6: " + diff.detail,
      };
    }
    return { ok: true };
  };

  const classifyPostFailure = async (
    registered: boolean,
    failDetail: string,
  ): Promise<RemoveCandidateResult> => {
    const diffRes = runPostDiff6();
    if (!diffRes.ok) {
      await options.admission.release(options.hold);
      return {
        ok: false,
        verdict: "keep",
        reason: "remove-failed",
        next: recoveryNext("branch4"),
        exitCode: 1,
        mutated: true,
        branch: 4,
        detail: diffRes.detail + " (" + failDetail + ")",
      };
    }
    if (monotonic() >= postDeadline) {
      await options.admission.release(options.hold);
      return {
        ok: false,
        verdict: "keep",
        reason: "remove-failed",
        next: recoveryNext("branch4"),
        exitCode: 1,
        mutated: true,
        branch: 4,
        detail: "D_post expired before post-failure lstat (" + failDetail + ")",
      };
    }
    options.onEvent?.("post:lstat");
    const targetStat = lstatPath(payload.canonicalTarget);
    const gitFileStat = lstatPath(join(payload.canonicalTarget, ".git"));
    const adminStat = lstatPath(payload.canonicalAdmin);
    const liveAdminMatchesRecorded =
      registered &&
      targetStat.status === "present" &&
      targetStat.kind === "dir" &&
      gitFileStat.status === "present" &&
      gitFileStat.kind === "file"
        ? readGitPointerMatchesAdmin(payload.canonicalTarget, payload.canonicalAdmin)
        : false;

    const classification = classifyDispatchState({
      record: dispatchRecord,
      registered,
      targetStat,
      gitFileStat,
      recordedAdminStat: adminStat,
      liveAdminMatchesRecorded,
    });

    if (classification.branch === 1) {
      if (journalBase === undefined) {
        await options.admission.release(options.hold);
        return {
          ok: false,
          verdict: "keep",
          reason: "record-failed",
          next: recoveryNext("branch1"),
          exitCode: 1,
          mutated: true,
          batchHalted: true,
          branch: 1,
          detail: "Journal directory unavailable to record aborted dispatch.",
        };
      }
      if (monotonic() >= postDeadline) {
        await options.admission.release(options.hold);
        return {
          ok: false,
          verdict: "keep",
          reason: "remove-failed",
          next: recoveryNext("branch4"),
          exitCode: 1,
          mutated: true,
          branch: 4,
          detail: "D_post expired before aborted dispatch commit (" + failDetail + ")",
        };
      }
      options.onEvent?.("post:commit-terminal");
      const committed = commitTerminalRecord(
        journalBase,
        dispatchRecord,
        "aborted",
        "Git worktree remove failed with intact checkout: " + failDetail,
        { resolvedAt: new Date(now()).toISOString(), dirCheck: journalDirCheck },
      );
      if (!committed.ok) {
        await options.admission.release(options.hold);
        return {
          ok: false,
          verdict: "keep",
          reason: "record-failed",
          next: recoveryNext("branch1"),
          exitCode: 1,
          mutated: true,
          batchHalted: true,
          branch: 1,
          detail: committed.detail,
        };
      }
      options.onEvent?.("post:release-locks");
      await options.admission.release(options.hold);
      return {
        ok: false,
        verdict: "keep",
        reason: "remove-failed",
        next: safeRetryNext,
        exitCode: 1,
        mutated: true,
        branch: 1,
        detail: failDetail,
      };
    }

    // Branches 2, 3, 4, or superseded after failed/timed-out removal: retain remove-dispatched -> H.
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: recoveryNext(branchKeyFor(classification.branch)),
      exitCode: 1,
      mutated: true,
      branch: classification.branch,
      detail: classification.detail + " (" + failDetail + ")",
    };
  };

  const cleanGitExit =
    mutResult.ok &&
    mutResult.exitCode === 0 &&
    mutResult.signal === null &&
    !mutResult.timedOut &&
    exitedBeforeCommitDeadline;

  const listRes = await runPostWorktreeList();
  if (!listRes.ok) {
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: recoveryNext("branch4"),
      exitCode: 1,
      mutated: true,
      branch: 4,
      detail: listRes.detail,
    };
  }

  if (!cleanGitExit) {
    const failDetail = mutResult.timedOut
      ? "git worktree remove exceeded D_commit"
      : !exitedBeforeCommitDeadline
        ? "git worktree remove finished at or past D_commit"
        : "git worktree remove failed (exit=" +
          String(mutResult.exitCode) +
          ", signal=" +
          String(mutResult.signal) +
          (mutResult.stderrTail !== "" ? ", stderr=" + mutResult.stderrTail.trim() : "") +
          ")";
    return classifyPostFailure(listRes.registered, failDetail);
  }

  // Exit 0 strictly before D_commit, yet registration still exists -> classify via B13.
  if (listRes.registered) {
    return classifyPostFailure(true, "git worktree remove exited 0 but registration still exists");
  }

  // Step 7.3.2: diff #6 (post-Git variant, B14) AFTER worktree list and IMMEDIATELY BEFORE lstat (F29 7.3).
  const diff6 = runPostDiff6();
  if (!diff6.ok) {
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: recoveryNext("branch4"),
      exitCode: 1,
      mutated: true,
      branch: 4,
      detail: diff6.detail,
    };
  }

  if (monotonic() >= postDeadline) {
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: recoveryNext("branch4"),
      exitCode: 1,
      mutated: true,
      branch: 4,
      detail: "D_post expired before post-removal lstat",
    };
  }

  options.onEvent?.("post:lstat");
  const adminStat = lstatPath(payload.canonicalAdmin);
  const targetStat = lstatPath(payload.canonicalTarget);
  if (adminStat.status !== "missing" || targetStat.status !== "missing") {
    const branch = targetStat.status === "present" ? 3 : 4;
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: recoveryNext(branch === 3 ? "branch3" : "branch4"),
      exitCode: 1,
      mutated: true,
      branch,
      detail:
        "Post-removal lstat expected ENOENT for target and admin (target=" +
        targetStat.status +
        ", admin=" +
        adminStat.status +
        ").",
    };
  }

  // If attached (branch !== null), prove local branch still exists.
  if (payload.branch !== null) {
    const refCap = remainingPost();
    if (refCap <= 0) {
      await options.admission.release(options.hold);
      return {
        ok: false,
        verdict: "keep",
        reason: "remove-failed",
        next: recoveryNext("branch4"),
        exitCode: 1,
        mutated: true,
        branch: 4,
        detail: "D_post expired before branch verification.",
      };
    }
    options.onEvent?.("post:show-ref");
    try {
      await inspectGit(
        options.program,
        options.common,
        [
          "--git-dir=" + options.common,
          "show-ref",
          "--verify",
          "--quiet",
          "refs/heads/" + payload.branch,
        ],
        undefined,
        refCap,
      );
    } catch (error) {
      await options.admission.release(options.hold);
      return {
        ok: false,
        verdict: "keep",
        reason: "remove-failed",
        next: recoveryNext("branch4"),
        exitCode: 1,
        mutated: true,
        branch: 4,
        detail:
          "Post-removal branch verification failed for refs/heads/" +
          payload.branch +
          ": " +
          (error instanceof Error ? error.message : String(error)),
      };
    }
    if (monotonic() >= postDeadline) {
      await options.admission.release(options.hold);
      return {
        ok: false,
        verdict: "keep",
        reason: "remove-failed",
        next: recoveryNext("branch4"),
        exitCode: 1,
        mutated: true,
        branch: 4,
        detail: "D_post expired during branch verification.",
      };
    }
  }

  // Step 7.3.3: Commit durable `completed` terminal record BEFORE releasing locks!
  if (journalBase === undefined) {
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "record-failed",
      next: recoveryNext("branch2"),
      exitCode: 1,
      mutated: true,
      batchHalted: true,
      detail: "Journal directory unavailable to commit completed record.",
    };
  }
  if (monotonic() >= postDeadline) {
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "remove-failed",
      next: recoveryNext("branch4"),
      exitCode: 1,
      mutated: true,
      branch: 4,
      detail: "D_post expired before committing completed record.",
    };
  }

  options.onEvent?.("post:commit-terminal");
  const committed = commitTerminalRecord(
    journalBase,
    dispatchRecord,
    "completed",
    "Worktree removed and verified in Step 7.",
    { resolvedAt: new Date(now()).toISOString(), dirCheck: journalDirCheck },
  );
  if (!committed.ok) {
    await options.admission.release(options.hold);
    return {
      ok: false,
      verdict: "keep",
      reason: "record-failed",
      next: recoveryNext("branch2"),
      exitCode: 1,
      mutated: true,
      batchHalted: true,
      detail: committed.detail,
    };
  }

  // Only AFTER durable `completed` sync and dispatch removal, release locks in reverse order.
  options.onEvent?.("post:release-locks");
  await options.admission.release(options.hold);

  return {
    ok: true,
    verdict: "retired",
    reason: "retired",
    next: safeListNext,
    exitCode: 0,
    mutated: true,
    completedPath: committed.path,
  };
}
