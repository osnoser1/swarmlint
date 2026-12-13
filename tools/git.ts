import { execFile, execFileSync, spawnSync } from "node:child_process";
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

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export function runCommand(command: string, args: string[], cwd: string): CommandResult {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  if (result.status === null) {
    throw new Error(
      `${command} could not finish (${result.error?.message ?? result.signal ?? "unknown cause"}). Check the executable and retry in ${cwd}.`,
    );
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export async function runCommandAsync(
  command: string,
  args: string[],
  cwd: string,
  timeout = 0,
): Promise<CommandResult & { executionError: boolean }> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { cwd, timeout, maxBuffer: 128 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const status = typeof error?.code === "number" ? error.code : error === null ? 0 : 1;
        const executionError = error !== null && typeof error.code !== "number";
        const detail =
          error?.killed === true && timeout > 0
            ? `Timed out after ${timeout / 1000} seconds. Check for a stalled process before rerunning ${command} ${args.join(" ")}.`
            : executionError
              ? error.message
              : "";
        resolve({
          status,
          stdout,
          stderr: [stderr, detail].filter(Boolean).join("\n"),
          executionError,
        });
      },
    );
  });
}
