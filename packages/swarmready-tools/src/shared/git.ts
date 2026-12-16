import { execFileSync } from "node:child_process";

export function gitContext(cwd: string): {
  topLevel: string;
  commonDir: string;
  branch: string | null;
  head: string;
} {
  function git(...args: string[]): string {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    }).replace(/\n$/u, "");
  }
  return {
    topLevel: git("rev-parse", "--show-toplevel"),
    commonDir: git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    branch: git("branch", "--show-current") || null,
    head: git("rev-parse", "HEAD"),
  };
}

export function originUrl(cwd: string): string | undefined {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

export function macProcessStart(pid: number): string {
  return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  }).trim();
}

export function worktreePaths(cwd: string): string[] {
  return execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice(9));
}
