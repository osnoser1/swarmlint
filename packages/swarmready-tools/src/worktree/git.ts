import { execFileSync, spawnSync } from "node:child_process";

// Keep registration bytes intact and ignore any repository inherited from a hook.
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return env;
}
export function inspectGit(cwd: string, args: string[]): Buffer {
  return execFileSync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "status.showUntrackedFiles=normal",
      ...args,
    ],
    {
      cwd,
      timeout: 2000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...cleanEnv(),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
}

// Run read-only inspection adapters without a shell. Discard stderr and bound output and runtime.
export function observe(command: string[], timeout: number): { pid: number; output: string } {
  const [exe, ...args] = command;
  if (exe === undefined) throw new Error("Missing executable");
  const result = spawnSync(exe, args, {
    killSignal: "SIGKILL",
    timeout,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
    env: { ...cleanEnv(), GIT_OPTIONAL_LOCKS: "0" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Inspection command failed");
  return {
    pid: result.pid,
    output: new TextDecoder("utf8", { fatal: true }).decode(result.stdout),
  };
}
