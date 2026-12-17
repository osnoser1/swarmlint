import { execFileSync } from "node:child_process";

// Keep registration bytes intact and ignore any repository inherited from a hook.
export function inspectGit(cwd: string, args: string[]): Buffer {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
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
        ...env,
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
export function observe(command: string[], timeout: number): string {
  const [exe, ...args] = command;
  if (exe === undefined) throw new Error("Missing executable");
  const bytes = execFileSync(exe, args, {
    timeout,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return new TextDecoder("utf8", { fatal: true }).decode(bytes);
}
