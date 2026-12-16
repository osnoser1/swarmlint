import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
  statfsSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { fingerprint, gitContext, originUrl, ToolError, worktreePaths } from "../shared/index.ts";
import type { ActorMetadata, DurableRunOptions, EvidenceManifestV2, StoreConfig } from "./types.ts";

export function refuse(reason: string, action: string): never {
  throw new ToolError("EVIDENCE_INVALID", reason, action);
}

export function flush(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function checkDir(path: string): void {
  const info = lstatSync(path);
  if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 || info.uid !== process.getuid?.())
    refuse(
      "Unsafe evidence directory " + path,
      "Use an owned directory with mode 0700 and no symlinks.",
    );
}

export function subdir(start: string, ...segments: string[]): string {
  let parent = start;
  for (const name of segments) {
    if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\0"))
      refuse("Invalid evidence path component.", "Use a single nonempty path segment.");
    const path = join(parent, name);
    if (mkdirSync(path, { recursive: true, mode: 0o700 }) !== undefined) flush(parent);
    checkDir(path);
    parent = path;
  }
  return parent;
}

export function storeRoot(config: StoreConfig): string {
  const state =
    (process.env.XDG_STATE_HOME === "" ? undefined : process.env.XDG_STATE_HOME) ??
    join(homedir(), process.platform === "darwin" ? "Library/Application Support" : ".local/state");
  const root = resolve(
    process.env.AGENT_EVIDENCE_ROOT ?? config.root ?? join(state, "agent-evidence"),
  );
  let ancestor = root;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
  for (let path = realpathSync(ancestor); ; path = dirname(path)) {
    if (lstatSync(join(path, ".git"), { throwIfNoEntry: false }))
      refuse(
        "Evidence root inside a Git checkout.",
        "Set AGENT_EVIDENCE_ROOT outside all worktrees.",
      );
    if (path === dirname(path)) break;
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  checkDir(root);
  return realpathSync(root);
}

function remoteKey(cwd: string): string | undefined {
  const remote = originUrl(cwd);
  if (remote === undefined) return undefined;
  try {
    const url = new URL(
      remote.includes("://") ? remote : remote.replace(/^(?:[^@/]+@)?([^:/]+):/u, "ssh://$1/"),
    );
    if (url.hostname)
      return url.hostname.toLowerCase() + url.pathname.replace(/\/?$/u, "").replace(/\.git$/iu, "");
  } catch {
    return undefined;
  }
  return undefined;
}

export function context(
  options: DurableRunOptions,
  config: StoreConfig,
  root: string,
): Pick<EvidenceManifestV2, "repo" | "actor" | "source"> {
  let git;
  try {
    git = gitContext(options.worktree ?? process.cwd());
  } catch {
    if (options.worktree !== undefined || options.repo === undefined)
      refuse(
        "Cannot resolve checkout.",
        "Supply a checked-out worktree or an explicit repo outside Git.",
      );
  }
  if (
    git &&
    worktreePaths(git.topLevel).some((path) => root === path || root.startsWith(path + "/"))
  )
    refuse("Store inside registered worktree.", "Set AGENT_EVIDENCE_ROOT outside Git.");
  const worktree = git ? realpathSync(git.topLevel) : null;
  const key =
    options.repo ??
    (git &&
      (remoteKey(git.topLevel) ??
        "local-" + fingerprint(realpathSync(git.commonDir)).slice(0, 12)));
  const repo = (
    key?.split("/").length === 2 ? (config.defaultHost ?? "github.com") + "/" + key : key
  )?.toLowerCase();
  if (
    repo === undefined ||
    (!/^local-[a-f0-9]{12}$/u.test(repo) &&
      (repo.split("/").length !== 3 ||
        repo
          .split("/")
          .some((part) => !/^[a-z0-9._-]+$/u.test(part) || part === "." || part === "..")))
  )
    refuse("Invalid repository key.", "Use host/owner/repo, owner/repo or local-<sha12>.");
  const source = {
    worktree,
    branch: git?.branch ?? null,
    headSha: git?.head ?? null,
    initialChangeRequest:
      options.changeRequest ?? (options.pr === undefined ? null : "pr-" + options.pr),
  };
  const agent =
    options.actor?.agentRunId ??
    process.env.AGENT_EVIDENCE_RUN_ID ??
    process.env[config.actorEnv?.agentRunId ?? "AO_RUN_ID"];
  const session =
    options.actor?.sessionId ??
    process.env.AGENT_EVIDENCE_SESSION_ID ??
    process.env[config.actorEnv?.sessionId ?? "T3CODE_THREAD_ID"];
  const actor: ActorMetadata = {
    agentRunId: agent,
    sessionId: session,
    harness: options.actor?.harness,
    role: options.actor?.role,
  };
  return { repo, source, actor };
}

function device(path: string) {
  return statSync(path).dev;
}

export function preflight(
  base: string,
  config: StoreConfig,
  estimate: number,
  getDevice = device,
): void {
  const devices = ["incoming", "blobs", "runs", "quarantine", "trash"].map((name) =>
    getDevice(subdir(base, name)),
  );
  if (new Set(devices).size !== 1)
    refuse("Evidence directories span devices.", "Move all store directories onto one filesystem.");
  const { bsize, blocks, bavail } = statfsSync(base);
  const gb = 1e9;
  const floor =
    config.quotas?.diskHeadroomBytes ??
    Math.min(20, Math.max(2, Math.round((blocks * bsize * 0.05) / gb))) * gb;
  const required = estimate * 1.5 + floor;
  if (!Number.isSafeInteger(floor) || floor < 0)
    refuse("Invalid disk headroom.", "Use nonnegative integer bytes.");
  if (bavail * bsize < required)
    throw new ToolError(
      "EVIDENCE_DISK_HEADROOM",
      (bavail * bsize) / gb + " GB free, " + required / gb + " GB required.",
      "swarmready evidence prune --all --apply",
    );
}
