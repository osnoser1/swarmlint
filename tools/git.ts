import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function repositoryRoot(): string {
  const root = git(
    ["rev-parse", "--show-toplevel"],
    fileURLToPath(new URL(".", import.meta.url)),
  ).trim();
  if (root === "")
    throw new Error("Cannot resolve the Git repository root. Run from a swarmready checkout.");
  return root;
}

export function gitFiles(root: string, options: string[] = []): string[] {
  return git(["ls-files", "-z", ...options], root)
    .split("\0")
    .filter(Boolean);
}

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}
