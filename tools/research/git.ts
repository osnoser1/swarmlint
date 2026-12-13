import { runCommand } from "../git.ts";

export function git(cwd: string, ...args: string[]): string {
  const result = runCommand("git", args, cwd);
  if (result.status !== 0) {
    throw new Error(
      `Git ${args[0] ?? ""} failed in ${cwd}. ${result.stderr.trim()} Verify the repository and ref, then retry.`,
    );
  }
  return result.stdout;
}
