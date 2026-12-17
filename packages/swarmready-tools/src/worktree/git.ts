import { execFileSync } from "node:child_process";

// Keep registration bytes intact and ignore any repository inherited from a hook.
export function inspectGit(cwd: string, args: string[]): Buffer {
  return inspectGitInput(cwd, args, "");
}
export function inspectGitInput(cwd: string, args: string[], input: string): Buffer {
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
      "-c",
      "core.excludesFile=/dev/null",
      "-c",
      "core.attributesFile=/dev/null",
      "-c",
      "core.ignoreCase=false",
      "-c",
      "core.trustctime=true",
      "-c",
      "core.checkStat=default",
      ...args,
    ],
    {
      cwd,
      timeout: 2000,
      maxBuffer: 16 * 1024 * 1024,
      input,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...env,
        // Match config keys bytewise so invalid UTF-8 cannot hide a filter driver.
        LC_ALL: "C",
        XDG_CONFIG_HOME: "/dev/null",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
}
