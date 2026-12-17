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
