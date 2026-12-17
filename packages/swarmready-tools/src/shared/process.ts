import { execFile, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";

import { isTimestamp } from "./files.ts";

export interface Owner {
  pid: number;
  processToken: string | null;
  startedAt: string;
}

// The start time tells a live owner apart from a process that reused its PID.
// Fixed TZ and locale keep the macOS token equal across callers.
export function processToken(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): string | null {
  try {
    if (platform === "darwin")
      return (
        execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
          encoding: "utf8",
          env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
          stdio: ["ignore", "pipe", "ignore"],
        }).trim() || null
      );
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch {
    return null;
  }
}

export function currentOwner(): Owner {
  return {
    pid: process.pid,
    processToken: processToken(process.pid),
    startedAt: new Date().toISOString(),
  };
}

export function parseOwner(value: unknown): Owner | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { pid, processToken: token, startedAt } = value as Record<string, unknown>;
  // process.kill accepts signed 32-bit PIDs. Zero and negative values can target groups.
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 1 || pid > 2147483647)
    return undefined;
  if ((token !== null && (typeof token !== "string" || token === "")) || !isTimestamp(startedAt))
    return undefined;
  return { pid, processToken: token, startedAt };
}

// Unknown tokens count as alive, so callers never take over a running owner.
export function ownerAlive(owner: Owner): boolean {
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code !== "EPERM") throw error;
  }
  const token = processToken(owner.pid);
  return token === null || owner.processToken === null || token === owner.processToken;
}

export function runCommand(argv: string[], input: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      argv[0] ?? "",
      argv.slice(1),
      { timeout, killSignal: "SIGKILL" },
      (error, out) => (error ? reject(error) : resolve(out)),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

export function detached(argv: string[], env: Record<string, string>): void {
  const child = spawn(argv[0] ?? "", argv.slice(1), {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, ...env },
  });
  child.on("error", () => {
    /* Scheduled maintenance can retry a missed request. */
  });
  child.unref();
}
