import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  type BigIntStats,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { shellQuote } from "../shared/output.ts";
import { discoverGit, type GitInspection } from "./git.ts";
import { closeOnExec, isTmpPath } from "./lock-dir.ts";
import {
  excludeOverlapsPath,
  matchesExclude,
  sanitizeDiagnostic,
  type ProjectWorktreeConfig,
} from "./setup-config.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const controlChars = /[\p{Cc}]/u;
const maxSymlinkHops = 40;
const tmpFilesystems = new Set(["tmpfs", "ramfs"]);

export type SetupPreflightReason =
  | "setup-source-invalid"
  | "setup-source-missing"
  | "setup-target-invalid"
  | "setup-target-is-primary"
  | "setup-target-tmp"
  | "setup-symlink-escape"
  | "setup-exclusion-violation";

export interface VerifiedSource {
  readonly stepId: string;
  readonly kind: "copy" | "merge";
  readonly relPath: string;
  readonly canonicalPath: string;
  readonly isSymlink: boolean;
}

export interface MissingSource {
  readonly stepId: string;
  readonly kind: "copy" | "merge";
  readonly relPath: string;
}

export interface SetupPreflightSuccess {
  readonly ok: true;
  readonly canonicalPrimary: string;
  readonly canonicalTarget: string;
  readonly sourceMode: "explicit" | "common-dir";
  readonly requiredSources: readonly VerifiedSource[];
  readonly skippedSources: readonly MissingSource[];
  readonly prunedExcludes: readonly string[];
}

export interface SetupPreflightFailure {
  readonly ok: false;
  readonly reason: SetupPreflightReason;
  readonly detail: string;
  readonly next: string;
  readonly stepId?: string;
  readonly path?: string;
}

export type SetupPreflightResult = SetupPreflightSuccess | SetupPreflightFailure;

export interface SetupPreflightOptions {
  readonly config: ProjectWorktreeConfig;
  readonly target: string;
  readonly source?: string;
  readonly cwd?: string;
  readonly git?: GitInspection;
  readonly allowTmpTarget?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly readMountinfo?: () => string;
  readonly readFdinfo?: (fd: number) => string;
  readonly readFdPath?: (fd: number) => string;
  readonly repairCommand?: string;
}

function normalizeDirPath(p: string): string {
  const resolved = resolve(p);
  return resolved.length > 1 && resolved.endsWith("/") ? resolved.slice(0, -1) : resolved;
}

function insideRoot(candidate: string, root: string): boolean {
  const normRoot = normalizeDirPath(root);
  return normRoot === "/"
    ? candidate.startsWith("/") && candidate !== "/"
    : candidate.startsWith(normRoot + "/");
}

function isValidAbsPath(p: string): boolean {
  return p !== "" && isAbsolute(p) && !p.includes("\0") && !controlChars.test(p);
}

function fail(
  reason: SetupPreflightReason,
  detail: string,
  next: string,
  extra?: { readonly stepId?: string; readonly path?: string },
): SetupPreflightFailure {
  return {
    ok: false,
    reason,
    detail: sanitizeDiagnostic(detail),
    next: sanitizeDiagnostic(next),
    ...(extra?.stepId !== undefined ? { stepId: extra.stepId } : {}),
    ...(extra?.path !== undefined ? { path: sanitizeDiagnostic(extra.path) } : {}),
  };
}

// Canonicalize an existing path without calling realpathSync (disallowed by
// worktree-program lint guard). Walks segments via lstatSync/readlinkSync.
export function canonicalizePath(
  input: string,
):
  | { readonly ok: true; readonly canonical: string }
  | { readonly ok: false; readonly code: string; readonly detail: string } {
  if (!isValidAbsPath(input)) {
    return { ok: false, code: "EINVAL", detail: "path must be absolute without control chars" };
  }
  const normalized = normalizeDirPath(input);
  let cur = "/";
  const queue = normalized === "/" ? [] : normalized.slice(1).split("/");
  let hops = 0;
  while (queue.length > 0) {
    const seg = queue.shift() as string;
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      cur = dirname(cur);
      continue;
    }
    const next = cur === "/" ? "/" + seg : cur + "/" + seg;
    let st: BigIntStats;
    try {
      st = lstatSync(next, { bigint: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      return { ok: false, code, detail: "cannot inspect path (" + code + ")" };
    }
    if (st.isSymbolicLink()) {
      hops++;
      if (hops > maxSymlinkHops) {
        return { ok: false, code: "ELOOP", detail: "symlink loop exceeded limit" };
      }
      let target: string;
      try {
        target = readlinkSync(next);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "unknown";
        return { ok: false, code, detail: "cannot read symlink (" + code + ")" };
      }
      if (target === "" || target.includes("\0")) {
        return { ok: false, code: "EINVAL", detail: "invalid symlink target" };
      }
      const nextResolved = isAbsolute(target)
        ? normalizeDirPath(target)
        : normalizeDirPath(resolve(cur, target));
      cur = "/";
      queue.unshift(...(nextResolved === "/" ? [] : nextResolved.slice(1).split("/")));
    } else {
      cur = next;
    }
  }
  return { ok: true, canonical: cur };
}

function findMountType(mountinfo: string, mntId: string): string | undefined {
  for (const line of mountinfo.split("\n")) {
    if (!line) continue;
    const parts = line.split(" ");
    if (parts[0] !== mntId) continue;
    const dash = parts.indexOf("-", 6);
    if (dash < 6 || parts.length !== dash + 4) return undefined;
    return parts[dash + 1];
  }
  return undefined;
}

function verifyDirectoryFd(
  dir: string,
  readFdPath?: (fd: number) => string,
):
  | {
      readonly ok: true;
      readonly fd: number;
      readonly stat: BigIntStats;
      readonly canonical: string;
    }
  | { readonly ok: false; readonly detail: string } {
  let fd: number;
  try {
    const flags =
      constants.O_RDONLY |
      constants.O_DIRECTORY |
      constants.O_NOFOLLOW |
      (process.platform === "linux" ? closeOnExec : 0);
    fd = openSync(dir, flags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    return { ok: false, detail: "cannot open directory (" + code + ")" };
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    const listed = lstatSync(dir, { bigint: true });
    if (
      !opened.isDirectory() ||
      !listed.isDirectory() ||
      opened.dev !== listed.dev ||
      opened.ino !== listed.ino
    ) {
      closeSync(fd);
      return { ok: false, detail: "directory changed during verification" };
    }
    let canonical = dir;
    if (process.platform === "linux" || readFdPath !== undefined) {
      try {
        canonical = (readFdPath ?? ((id) => readlinkSync("/proc/self/fd/" + String(id))))(fd);
      } catch {
        closeSync(fd);
        return { ok: false, detail: "cannot resolve canonical directory path" };
      }
      if (!isAbsolute(canonical) || canonical.endsWith(" (deleted)")) {
        closeSync(fd);
        return { ok: false, detail: "directory is deleted or unresolvable" };
      }
    }
    return { ok: true, fd, stat: opened, canonical: normalizeDirPath(canonical) };
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error on failure cleanup.
    }
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    return { ok: false, detail: "cannot stat directory (" + code + ")" };
  }
}

interface FirstWorktreeEntry {
  readonly path: string;
  readonly bare: boolean;
}

function parseFirstWorktree(raw: Buffer): FirstWorktreeEntry | undefined {
  let decoded: string;
  try {
    decoded = utf8.decode(raw);
  } catch {
    return undefined;
  }
  const fields = decoded.split("\0");
  let firstPath: string | undefined;
  let bare = false;
  for (const field of fields) {
    if (field === "") {
      if (firstPath !== undefined) return { path: firstPath, bare };
      continue;
    }
    if (firstPath === undefined) {
      if (field.startsWith("worktree ")) {
        firstPath = field.slice("worktree ".length);
      }
      continue;
    }
    if (field === "bare") bare = true;
  }
  return firstPath === undefined ? undefined : { path: firstPath, bare };
}

function checkTmpMount(
  fd: number,
  options: SetupPreflightOptions,
): { readonly ok: true } | { readonly ok: false; readonly fsType: string } {
  const platform = options.platform ?? process.platform;
  if (
    platform !== "linux" &&
    options.readFdinfo === undefined &&
    options.readMountinfo === undefined
  ) {
    return { ok: true };
  }
  let mntId: string | undefined;
  try {
    const fdinfo = (
      options.readFdinfo ?? ((id) => readFileSync("/proc/self/fdinfo/" + String(id), "latin1"))
    )(fd);
    mntId = /^mnt_id:\s+(\d+)$/mu.exec(fdinfo)?.[1];
  } catch {
    return { ok: true };
  }
  if (mntId === undefined) return { ok: true };
  let fsType: string | undefined;
  try {
    const table = (
      options.readMountinfo ?? (() => readFileSync("/proc/self/mountinfo", "latin1"))
    )();
    fsType = findMountType(table, mntId);
  } catch {
    return { ok: true };
  }
  if (fsType !== undefined && tmpFilesystems.has(fsType)) return { ok: false, fsType };
  return { ok: true };
}

type InsideResolveResult =
  | { readonly status: "ok"; readonly canonical: string; readonly isSymlink: boolean }
  | { readonly status: "missing"; readonly detail: string }
  | { readonly status: "escape"; readonly detail: string }
  | { readonly status: "error"; readonly detail: string };

// Resolve a repo-relative path within canonicalPrimary, verifying at every
// symlink hop (including dangling symlinks) that the target stays inside
// canonicalPrimary before touching the destination.
function resolveInsidePrimary(
  canonicalPrimary: string,
  relPath: string,
  expectedKind: "file" | "dir",
): InsideResolveResult {
  let cur = canonicalPrimary;
  const queue = relPath.split("/");
  let hops = 0;
  let sawSymlink = false;
  while (queue.length > 0) {
    const seg = queue.shift() as string;
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      const parent = dirname(cur);
      if (parent !== canonicalPrimary && !insideRoot(parent, canonicalPrimary)) {
        return { status: "escape", detail: "source path escapes primary checkout via .." };
      }
      cur = parent;
      continue;
    }
    const next = cur === "/" ? "/" + seg : cur + "/" + seg;
    if (!insideRoot(next, canonicalPrimary)) {
      return { status: "escape", detail: "source path resolves outside primary checkout" };
    }
    let st: BigIntStats;
    try {
      st = lstatSync(next, { bigint: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      if (code === "ENOENT") return { status: "missing", detail: "source path does not exist" };
      return { status: "error", detail: "cannot inspect source path (" + code + ")" };
    }
    if (st.isSymbolicLink()) {
      sawSymlink = true;
      hops++;
      if (hops > maxSymlinkHops) {
        return { status: "escape", detail: "source symlink loop exceeded limit" };
      }
      let linkTarget: string;
      try {
        linkTarget = readlinkSync(next);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "unknown";
        return { status: "error", detail: "cannot read source symlink (" + code + ")" };
      }
      if (linkTarget === "" || linkTarget.includes("\0")) {
        return { status: "escape", detail: "source symlink target is invalid" };
      }
      const resolvedTarget = isAbsolute(linkTarget)
        ? normalizeDirPath(linkTarget)
        : normalizeDirPath(resolve(cur, linkTarget));
      if (!insideRoot(resolvedTarget, canonicalPrimary)) {
        return {
          status: "escape",
          detail: "source symlink escapes primary checkout",
        };
      }
      const relTarget = resolvedTarget.slice(canonicalPrimary.length + 1);
      cur = canonicalPrimary;
      queue.unshift(...relTarget.split("/"));
    } else {
      cur = next;
    }
  }
  if (!insideRoot(cur, canonicalPrimary)) {
    return { status: "escape", detail: "resolved source path is outside primary checkout" };
  }
  if (expectedKind === "file") {
    let fd: number;
    try {
      fd = openSync(
        cur,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | closeOnExec,
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      if (code === "ENOENT") return { status: "missing", detail: "source file disappeared" };
      if (code === "ELOOP")
        return { status: "escape", detail: "source file became a symlink during preflight" };
      return { status: "error", detail: "cannot open source file (" + code + ")" };
    }
    try {
      const opened = fstatSync(fd, { bigint: true });
      const listed = lstatSync(cur, { bigint: true });
      if (
        !opened.isFile() ||
        !listed.isFile() ||
        opened.dev !== listed.dev ||
        opened.ino !== listed.ino
      ) {
        return { status: "error", detail: "source path is not a regular file" };
      }
      return { status: "ok", canonical: cur, isSymlink: sawSymlink };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      return { status: "error", detail: "cannot stat source file (" + code + ")" };
    } finally {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
  const dirCheck = verifyDirectoryFd(cur);
  if (!dirCheck.ok)
    return { status: "error", detail: "source directory invalid: " + dirCheck.detail };
  try {
    closeSync(dirCheck.fd);
  } catch {
    // Ignore close errors.
  }
  return { status: "ok", canonical: dirCheck.canonical, isSymlink: sawSymlink };
}

function commonIndexHasEntries(commonDir: string): boolean {
  let fd: number;
  try {
    fd = openSync(
      join(commonDir, "index"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | closeOnExec,
    );
  } catch {
    return false;
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.size < 12n) return false;
    const header = Buffer.alloc(12);
    const n = readSync(fd, header, 0, 12, 0);
    if (n < 12) return false;
    if (header[0] !== 0x44 || header[1] !== 0x49 || header[2] !== 0x52 || header[3] !== 0x43)
      return false;
    const version = header.readUInt32BE(4);
    if (version !== 2 && version !== 3 && version !== 4) return false;
    return header.readUInt32BE(8) > 0;
  } catch {
    return false;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignore close errors during read cleanup.
    }
  }
}

function sourceRepairCommand(config: ProjectWorktreeConfig, target: string): string {
  return (
    config.commands.setup +
    " --source <primary-checkout> --target " +
    shellQuote(sanitizeDiagnostic(target))
  );
}

export async function preflightSetup(
  options: SetupPreflightOptions,
): Promise<SetupPreflightResult> {
  const { config, target } = options;
  const repair = options.repairCommand ?? config.commands.setup;
  const allowTmp = options.allowTmpTarget === true;

  if (!isValidAbsPath(target)) {
    return fail(
      "setup-target-invalid",
      "Target worktree path must be an absolute path without control characters.",
      repair,
    );
  }

  if (!allowTmp && isTmpPath(target)) {
    return fail(
      "setup-target-tmp",
      "Target worktree path " + target + " must not be under /tmp.",
      "Move the worktree to a local persistent filesystem outside /tmp and re-run " + repair + ".",
      { path: target },
    );
  }

  const targetCanon = canonicalizePath(target);
  if (!targetCanon.ok) {
    return fail(
      "setup-target-invalid",
      "Target worktree path " + target + " cannot be resolved (" + targetCanon.detail + ").",
      repair,
      { path: target },
    );
  }

  if (!allowTmp && isTmpPath(targetCanon.canonical)) {
    return fail(
      "setup-target-tmp",
      "Canonical target worktree path " + targetCanon.canonical + " must not be under /tmp.",
      "Move the worktree to a local persistent filesystem outside /tmp and re-run " + repair + ".",
      { path: targetCanon.canonical },
    );
  }

  const targetDir = verifyDirectoryFd(targetCanon.canonical, options.readFdPath);
  if (!targetDir.ok) {
    return fail(
      "setup-target-invalid",
      "Target worktree path " + target + " is invalid (" + targetDir.detail + ").",
      repair,
      { path: target },
    );
  }
  let canonicalTarget: string;
  try {
    canonicalTarget = targetDir.canonical;
    if (!allowTmp) {
      if (isTmpPath(canonicalTarget)) {
        return fail(
          "setup-target-tmp",
          "Canonical target worktree path " + canonicalTarget + " must not be under /tmp.",
          "Move the worktree to a local persistent filesystem outside /tmp and re-run " +
            repair +
            ".",
          { path: canonicalTarget },
        );
      }
      const mountCheck = checkTmpMount(targetDir.fd, options);
      if (!mountCheck.ok) {
        return fail(
          "setup-target-tmp",
          "Target worktree path " +
            canonicalTarget +
            " is on " +
            mountCheck.fsType +
            " which is forbidden for worktrees.",
          "Move the worktree to a local persistent filesystem outside tmpfs and re-run " +
            repair +
            ".",
          { path: canonicalTarget },
        );
      }
    }
  } finally {
    try {
      closeSync(targetDir.fd);
    } catch {
      // Ignore close errors.
    }
  }

  let canonicalPrimary: string;
  let sourceMode: "explicit" | "common-dir";
  const explicitSource = options.source;
  const cwd = options.cwd ?? process.cwd();
  const explicitSourceNext = sourceRepairCommand(config, canonicalTarget);

  if (explicitSource !== undefined) {
    if (!isValidAbsPath(explicitSource)) {
      return fail(
        "setup-source-invalid",
        "Primary source path must be an absolute path without control characters.",
        explicitSourceNext,
      );
    }
    const sourceCanon = canonicalizePath(explicitSource);
    if (!sourceCanon.ok) {
      return fail(
        "setup-source-invalid",
        "Primary source path " +
          explicitSource +
          " cannot be resolved (" +
          sourceCanon.detail +
          ").",
        explicitSourceNext,
        { path: explicitSource },
      );
    }
    const sourceDir = verifyDirectoryFd(sourceCanon.canonical, options.readFdPath);
    if (!sourceDir.ok) {
      return fail(
        "setup-source-invalid",
        "Primary source path " + explicitSource + " is invalid (" + sourceDir.detail + ").",
        explicitSourceNext,
        { path: explicitSource },
      );
    }
    canonicalPrimary = sourceDir.canonical;
    try {
      closeSync(sourceDir.fd);
    } catch {
      // Ignore close errors.
    }
    sourceMode = "explicit";
  } else {
    let commonDirRaw: Buffer;
    let registrationsRaw: Buffer;
    try {
      commonDirRaw = await discoverGit(undefined, canonicalTarget, cwd, "common-dir", options.git);
      registrationsRaw = await discoverGit(
        undefined,
        canonicalTarget,
        cwd,
        "registrations",
        options.git,
      );
    } catch (error) {
      return fail(
        "setup-source-invalid",
        "Cannot derive primary checkout from Git common directory (" +
          (error instanceof Error ? error.message : String(error)) +
          ").",
        explicitSourceNext,
        { path: canonicalTarget },
      );
    }

    let commonDirStr: string;
    try {
      commonDirStr = utf8.decode(commonDirRaw).replace(/\r?\n$/u, "");
    } catch {
      return fail(
        "setup-source-invalid",
        "Git common directory output contains invalid UTF-8.",
        explicitSourceNext,
        { path: canonicalTarget },
      );
    }
    if (!isValidAbsPath(commonDirStr)) {
      return fail(
        "setup-source-invalid",
        "Git common directory path is not a valid absolute path.",
        explicitSourceNext,
        { path: canonicalTarget },
      );
    }

    const commonCanon = canonicalizePath(commonDirStr);
    if (!commonCanon.ok) {
      return fail(
        "setup-source-invalid",
        "Git common directory cannot be resolved (" + commonCanon.detail + ").",
        explicitSourceNext,
        { path: commonDirStr },
      );
    }
    const commonDirCheck = verifyDirectoryFd(commonCanon.canonical, options.readFdPath);
    if (!commonDirCheck.ok) {
      return fail(
        "setup-source-invalid",
        "Git common directory is invalid (" + commonDirCheck.detail + ").",
        explicitSourceNext,
        { path: commonCanon.canonical },
      );
    }
    const commonStat = commonDirCheck.stat;
    const canonicalCommonDir = commonDirCheck.canonical;
    try {
      closeSync(commonDirCheck.fd);
    } catch {
      // Ignore close errors.
    }

    const first = parseFirstWorktree(registrationsRaw);
    if (first === undefined) {
      return fail(
        "setup-source-invalid",
        "Cannot determine primary checkout from Git worktree list.",
        explicitSourceNext,
        { path: canonicalCommonDir },
      );
    }
    if (first.bare) {
      return fail(
        "setup-source-invalid",
        "Common repository " +
          canonicalCommonDir +
          " is bare; pass --source <primary-checkout> explicitly.",
        explicitSourceNext,
        { path: canonicalCommonDir },
      );
    }

    const firstCanon = canonicalizePath(first.path);
    if (!firstCanon.ok) {
      return fail(
        "setup-source-invalid",
        "Registered primary worktree path cannot be resolved (" + firstCanon.detail + ").",
        explicitSourceNext,
        { path: first.path },
      );
    }
    const candidatePrimary = dirname(canonicalCommonDir);
    if (candidatePrimary === canonicalCommonDir || firstCanon.canonical !== candidatePrimary) {
      return fail(
        "setup-source-invalid",
        "Parent of Git common directory " +
          canonicalCommonDir +
          " is not the primary checkout (possible --separate-git-dir); pass --source explicitly.",
        explicitSourceNext,
        { path: canonicalCommonDir },
      );
    }

    const primaryCheck = verifyDirectoryFd(candidatePrimary, options.readFdPath);
    if (!primaryCheck.ok) {
      return fail(
        "setup-source-invalid",
        "Derived primary checkout " +
          candidatePrimary +
          " is invalid (" +
          primaryCheck.detail +
          ").",
        explicitSourceNext,
        { path: candidatePrimary },
      );
    }
    canonicalPrimary = primaryCheck.canonical;
    try {
      closeSync(primaryCheck.fd);
    } catch {
      // Ignore close errors.
    }

    const dotGitCheck = verifyDirectoryFd(join(canonicalPrimary, ".git"), options.readFdPath);
    if (!dotGitCheck.ok) {
      return fail(
        "setup-source-invalid",
        "Derived primary checkout " +
          canonicalPrimary +
          " does not contain a matching .git directory.",
        explicitSourceNext,
        { path: canonicalPrimary },
      );
    }
    const dotGitMatches =
      dotGitCheck.stat.dev === commonStat.dev && dotGitCheck.stat.ino === commonStat.ino;
    try {
      closeSync(dotGitCheck.fd);
    } catch {
      // Ignore close errors.
    }
    if (!dotGitMatches) {
      return fail(
        "setup-source-invalid",
        "Derived primary checkout .git directory does not match Git common directory.",
        explicitSourceNext,
        { path: canonicalPrimary },
      );
    }
    let onlyDotGit = false;
    try {
      onlyDotGit = readdirSync(canonicalPrimary).every((entry) => entry === ".git");
    } catch {
      return fail(
        "setup-source-invalid",
        "Cannot list derived primary checkout " + canonicalPrimary + ".",
        explicitSourceNext,
        { path: canonicalPrimary },
      );
    }
    // Git reports the parent of a --separate-git-dir named ".git" as the main
    // worktree even though that holder directory has no checked-out files.
    if (onlyDotGit && commonIndexHasEntries(canonicalCommonDir)) {
      return fail(
        "setup-source-invalid",
        "Parent of Git common directory " +
          canonicalCommonDir +
          " has no checkout files (possible --separate-git-dir); pass --source explicitly.",
        explicitSourceNext,
        { path: canonicalCommonDir },
      );
    }
    sourceMode = "common-dir";
  }

  if (canonicalTarget === canonicalPrimary) {
    return fail(
      "setup-target-is-primary",
      "Target worktree " +
        canonicalTarget +
        " is the primary checkout; refusing copy, merge, and resource setup.",
      repair,
      { path: canonicalTarget },
    );
  }

  const requiredSources: VerifiedSource[] = [];
  const skippedSources: MissingSource[] = [];
  const prunedExcludeSet = new Set<string>();

  for (const step of config.steps) {
    if (step.kind === "command") continue;
    const effectiveExcludes =
      step.exclude === undefined ? config.exclude : [...config.exclude, ...step.exclude];

    if (step.kind === "copy") {
      for (const relPath of step.paths) {
        const overlap = excludeOverlapsPath(relPath, effectiveExcludes, "copy");
        if (overlap !== undefined) {
          return fail(
            "setup-exclusion-violation",
            "Step " +
              step.id +
              " copy path " +
              relPath +
              " overlaps excluded pattern " +
              overlap +
              ".",
            repair,
            { stepId: step.id, path: relPath },
          );
        }
        const resolved = resolveInsidePrimary(canonicalPrimary, relPath, "file");
        if (resolved.status === "escape") {
          return fail(
            "setup-symlink-escape",
            "Step " + step.id + " source " + relPath + " fails boundary check: " + resolved.detail,
            repair,
            { stepId: step.id, path: relPath },
          );
        }
        if (resolved.status === "missing") {
          if (step.missing === "fail") {
            return fail(
              "setup-source-missing",
              "Step " +
                step.id +
                " required source " +
                relPath +
                " is missing in primary checkout.",
              repair,
              { stepId: step.id, path: relPath },
            );
          }
          skippedSources.push({ stepId: step.id, kind: "copy", relPath });
          continue;
        }
        if (resolved.status === "error") {
          return fail(
            "setup-source-invalid",
            "Step " + step.id + " source " + relPath + " is invalid: " + resolved.detail,
            repair,
            { stepId: step.id, path: relPath },
          );
        }
        const relCanonical = resolved.canonical.slice(canonicalPrimary.length + 1);
        if (matchesExclude(relCanonical, effectiveExcludes)) {
          return fail(
            "setup-exclusion-violation",
            "Step " +
              step.id +
              " source " +
              relPath +
              " resolves to excluded path " +
              relCanonical +
              ".",
            repair,
            { stepId: step.id, path: relPath },
          );
        }
        requiredSources.push({
          stepId: step.id,
          kind: "copy",
          relPath,
          canonicalPath: resolved.canonical,
          isSymlink: resolved.isSymlink,
        });
      }
      continue;
    }

    // merge step
    const srcOverlap = excludeOverlapsPath(step.sourceDir, effectiveExcludes, "merge");
    if (srcOverlap !== undefined) {
      return fail(
        "setup-exclusion-violation",
        "Step " +
          step.id +
          " merge sourceDir " +
          step.sourceDir +
          " overlaps excluded pattern " +
          srcOverlap +
          ".",
        repair,
        { stepId: step.id, path: step.sourceDir },
      );
    }
    const dstOverlap = excludeOverlapsPath(step.targetDir, effectiveExcludes, "merge");
    if (dstOverlap !== undefined) {
      return fail(
        "setup-exclusion-violation",
        "Step " +
          step.id +
          " merge targetDir " +
          step.targetDir +
          " overlaps excluded pattern " +
          dstOverlap +
          ".",
        repair,
        { stepId: step.id, path: step.targetDir },
      );
    }
    for (const ex of effectiveExcludes) {
      if (
        !ex.includes("*") &&
        (ex.startsWith(step.sourceDir + "/") || ex.startsWith(step.targetDir + "/"))
      ) {
        prunedExcludeSet.add(ex);
      }
    }

    const resolvedDir = resolveInsidePrimary(canonicalPrimary, step.sourceDir, "dir");
    if (resolvedDir.status === "escape") {
      return fail(
        "setup-symlink-escape",
        "Step " +
          step.id +
          " merge sourceDir " +
          step.sourceDir +
          " fails boundary check: " +
          resolvedDir.detail,
        repair,
        { stepId: step.id, path: step.sourceDir },
      );
    }
    if (resolvedDir.status === "missing") {
      if (step.missing === "fail") {
        return fail(
          "setup-source-missing",
          "Step " +
            step.id +
            " required merge sourceDir " +
            step.sourceDir +
            " is missing in primary checkout.",
          repair,
          { stepId: step.id, path: step.sourceDir },
        );
      }
      skippedSources.push({ stepId: step.id, kind: "merge", relPath: step.sourceDir });
      continue;
    }
    if (resolvedDir.status === "error") {
      return fail(
        "setup-source-invalid",
        "Step " +
          step.id +
          " merge sourceDir " +
          step.sourceDir +
          " is invalid: " +
          resolvedDir.detail,
        repair,
        { stepId: step.id, path: step.sourceDir },
      );
    }
    const relCanonicalDir = resolvedDir.canonical.slice(canonicalPrimary.length + 1);
    if (matchesExclude(relCanonicalDir, effectiveExcludes)) {
      return fail(
        "setup-exclusion-violation",
        "Step " +
          step.id +
          " merge sourceDir " +
          step.sourceDir +
          " resolves to excluded path " +
          relCanonicalDir +
          ".",
        repair,
        { stepId: step.id, path: step.sourceDir },
      );
    }
    requiredSources.push({
      stepId: step.id,
      kind: "merge",
      relPath: step.sourceDir,
      canonicalPath: resolvedDir.canonical,
      isSymlink: resolvedDir.isSymlink,
    });
  }

  return {
    ok: true,
    canonicalPrimary,
    canonicalTarget,
    sourceMode,
    requiredSources,
    skippedSources,
    prunedExcludes: [...prunedExcludeSet].sort(),
  };
}
