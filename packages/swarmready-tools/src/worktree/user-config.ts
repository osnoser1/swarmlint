import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { closeOnExec, currentUid } from "./lock-dir.ts";

const configMaxBytes = 65536;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface UserRetireConfigOptions {
  readonly configPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly preferenceCommand?: string;
  readonly expectedUid?: number;
  readonly excludedRoots?: readonly string[];
}

export type UserRetireConfigResult =
  | {
      readonly status: "ok";
      readonly path: string;
      readonly retire: "advise" | "auto";
      readonly autoRetireEnabled: boolean | undefined;
      readonly optOutLabels: readonly string[];
      readonly containers: "default" | "none";
    }
  | {
      readonly status: "disabled";
      readonly path: string;
      readonly reason: "user-retirement-disabled";
      readonly next: string;
    }
  | {
      readonly status: "unknown";
      readonly path: string;
      readonly reason: "unknown-retirement-preference";
      readonly next: string;
      readonly detail: string;
    };

export function defaultUserConfigPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg !== undefined && xdg !== "") {
    if (!isAbsolute(xdg)) return undefined;
    return join(xdg, "swarmready", "worktree.json");
  }
  const home = env.HOME !== undefined && env.HOME !== "" ? env.HOME : homedir();
  if (home === "" || !isAbsolute(home)) return undefined;
  return join(home, ".config", "swarmready", "worktree.json");
}

function insideExcluded(path: string, excluded: readonly string[]): boolean {
  return excluded.some((root) => path === root || path.startsWith(root + "/"));
}

// Read trusted user worktree preferences (outside repo/checkout) with
// O_NOFOLLOW | O_NONBLOCK and lstat === fstat owner/regular-file checks (O2, F9).
export function readUserRetireConfig(
  options: UserRetireConfigOptions = {},
): Promise<UserRetireConfigResult> {
  const next = options.preferenceCommand ?? "swarmready help worktree";
  const path = options.configPath ?? defaultUserConfigPath(options.env);
  if (path === undefined || !isAbsolute(path) || path.includes("\0")) {
    return Promise.resolve({
      status: "unknown",
      path: path ?? "",
      reason: "unknown-retirement-preference",
      next,
      detail: "unusable user config path",
    });
  }
  if (insideExcluded(path, options.excludedRoots ?? [])) {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "user config path inside repository or checkout",
    });
  }

  let listed: ReturnType<typeof lstatSync>;
  try {
    listed = lstatSync(path, { bigint: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "ENOENT") {
      // Absent user config defaults to advise (Design v5 Step 1.3).
      return Promise.resolve({
        status: "ok",
        path,
        retire: "advise",
        autoRetireEnabled: undefined,
        optOutLabels: [],
        containers: "default",
      });
    }
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "cannot inspect user config (" + code + ")",
    });
  }

  const rawUid = options.expectedUid ?? currentUid();
  if (rawUid === undefined) {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "cannot determine effective uid",
    });
  }
  const uid = BigInt(rawUid);
  if (
    !listed.isFile() ||
    listed.isSymbolicLink() ||
    listed.uid !== uid ||
    listed.size > BigInt(configMaxBytes)
  ) {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "user config must be an owner-owned regular file within 64 KiB",
    });
  }

  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | closeOnExec,
    );
  } catch (error) {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail:
        "cannot open user config (" + ((error as NodeJS.ErrnoException).code ?? "unknown") + ")",
    });
  }

  let raw: Buffer;
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== listed.dev ||
      opened.ino !== listed.ino ||
      opened.uid !== uid ||
      opened.nlink !== 1n ||
      opened.size > BigInt(configMaxBytes)
    ) {
      return Promise.resolve({
        status: "unknown",
        path,
        reason: "unknown-retirement-preference",
        next,
        detail: "user config identity or safety check failed",
      });
    }
    const buf = Buffer.alloc(configMaxBytes + 1);
    let len = 0;
    for (;;) {
      const n = readSync(fd, buf, len, buf.length - len, null);
      if (n === 0) break;
      len += n;
      if (len > configMaxBytes) {
        return Promise.resolve({
          status: "unknown",
          path,
          reason: "unknown-retirement-preference",
          next,
          detail: "user config exceeds 64 KiB",
        });
      }
    }
    raw = buf.subarray(0, len);
  } catch (error) {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail:
        "failed reading user config (" + ((error as NodeJS.ErrnoException).code ?? "unknown") + ")",
    });
  } finally {
    closeSync(fd);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8.decode(raw));
  } catch {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "malformed JSON in user config",
    });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "user config must be a JSON object",
    });
  }
  const obj = parsed as Record<string, unknown>;
  const retireVal = obj.retire ?? "advise";
  if (retireVal === "off") {
    return Promise.resolve({
      status: "disabled",
      path,
      reason: "user-retirement-disabled",
      next,
    });
  }
  if (retireVal !== "advise" && retireVal !== "auto") {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "invalid retire preference",
    });
  }

  let autoRetireEnabled: boolean | undefined;
  if (obj.autoRetireEnabled !== undefined) {
    if (typeof obj.autoRetireEnabled !== "boolean") {
      return Promise.resolve({
        status: "unknown",
        path,
        reason: "unknown-retirement-preference",
        next,
        detail: "autoRetireEnabled must be boolean",
      });
    }
    autoRetireEnabled = obj.autoRetireEnabled;
  }

  const optOutLabels: string[] = [];
  if (obj.optOutLabels !== undefined) {
    if (!Array.isArray(obj.optOutLabels)) {
      return Promise.resolve({
        status: "unknown",
        path,
        reason: "unknown-retirement-preference",
        next,
        detail: "optOutLabels must be an array of non-empty strings",
      });
    }
    for (const item of obj.optOutLabels) {
      if (typeof item !== "string" || item.trim() === "") {
        return Promise.resolve({
          status: "unknown",
          path,
          reason: "unknown-retirement-preference",
          next,
          detail: "optOutLabels must be an array of non-empty strings",
        });
      }
      optOutLabels.push(item);
    }
  }

  const containers = obj.containers ?? "default";
  if (containers !== "default" && containers !== "none") {
    return Promise.resolve({
      status: "unknown",
      path,
      reason: "unknown-retirement-preference",
      next,
      detail: "invalid containers preference",
    });
  }

  return Promise.resolve({
    status: "ok",
    path,
    retire: retireVal,
    autoRetireEnabled,
    optOutLabels,
    containers,
  });
}
