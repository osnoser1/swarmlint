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
