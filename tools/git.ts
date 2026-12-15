import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

export { spawn as spawnManagedCommand, spawnSync as spawnManagedCommandSync };

export function signalCommandGroup(pid: number, signal: NodeJS.Signals): void {
  process.kill(-pid, signal);
}

const maxBuffer = 128 * 1024 * 1024;
const activeGroups = new Set<number>();

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export function killActiveCommandGroups(): void {
  for (const pid of activeGroups) kill(-pid);
}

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
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer });
}

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

type AsyncOptions = { timeout: number; input?: string; maxBufferBytes?: number };

function asyncOptions(options: number | AsyncOptions): AsyncOptions {
  return typeof options === "number" ? { timeout: options } : options;
}

export function runCommand(
  command: string,
  args: string[],
  cwd: string,
  input?: string,
): CommandResult {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer, input });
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
  options: number | AsyncOptions = 0,
): Promise<CommandResult & { executionError: boolean; timedOut: boolean }> {
  const { timeout, input, maxBufferBytes = maxBuffer } = asyncOptions(options);
  return new Promise((resolve) => {
    const child =
      input === undefined
        ? spawn(command, args, { cwd, detached: timeout > 0, stdio: ["ignore", "pipe", "pipe"] })
        : spawn(command, args, { cwd, detached: timeout > 0, stdio: ["pipe", "pipe", "pipe"] });
    const pid = child.pid;
    if (pid !== undefined && timeout > 0) activeGroups.add(pid);
    let timedOut = false;
    let executionError: Error | undefined;
    let drainTimer: NodeJS.Timeout | undefined;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      if (pid !== undefined) kill(timeout > 0 ? -pid : pid);
    };
    const capture = (stream: Readable, name: string) =>
      captureOutput(stream, maxBufferBytes, () => {
        if (stopped || executionError !== undefined) return;
        executionError = new Error(
          `${name} exceeded the ${maxBufferBytes}-byte output limit; output truncated.`,
        );
        stop();
      });
    const stdout = capture(child.stdout, "stdout");
    const stderr = capture(child.stderr, "stderr");
    child.on("error", (error) => {
      executionError ??= error;
    });
    if (input !== undefined) {
      child.stdin?.on("error", (error) => {
        executionError ??= error;
      });
      child.stdin?.end(input);
    }
    const timer =
      timeout > 0 && pid !== undefined
        ? setTimeout(() => {
            timedOut = true;
            stop();
          }, timeout)
        : undefined;
    function finish(status: number | null, signal: NodeJS.Signals | null) {
      child.off("close", finish);
      child.off("exit", drain);
      clearTimeout(timer);
      clearTimeout(drainTimer);
      if (pid !== undefined && timeout > 0) activeGroups.delete(pid);
      const detail = executionError?.message ?? (signal === null ? "" : `Terminated by ${signal}.`);
      resolve({
        status: timedOut || executionError !== undefined ? 2 : (status ?? 1),
        stdout: stdout(),
        stderr: [stderr(), detail].filter(Boolean).join("\n"),
        executionError: timedOut || executionError !== undefined || status === null,
        timedOut,
      });
    }
    function drain(status: number | null, signal: NodeJS.Signals | null) {
      clearTimeout(timer);
      // A descendant outside the group can keep the pipes open after the child exits.
      drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(status, signal);
      }, 500);
    }
    child.once("exit", drain);
    child.once("close", finish);
  });
}

function captureOutput(stream: Readable, limit: number, onOverflow: () => void): () => string {
  const chunks: Buffer[] = [];
  let length = 0;
  stream.on("data", (chunk: Buffer) => {
    const remaining = limit - length;
    if (remaining > 0) {
      const captured = chunk.subarray(0, remaining);
      chunks.push(captured);
      length += captured.length;
    }
    if (chunk.length > remaining) onOverflow();
  });
  return () => Buffer.concat(chunks, length).toString("utf8");
}
