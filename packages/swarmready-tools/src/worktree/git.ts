import { execFileSync } from "node:child_process";

function runGit(cwd: string, args: string[], rawPath?: string): Buffer {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  const gitArgs = [
    "--no-optional-locks",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "status.showUntrackedFiles=normal",
    ...args,
  ];
  return execFileSync(
    rawPath === undefined ? "git" : "/bin/sh",
    rawPath === undefined
      ? gitArgs
      : [
          "-c",
          'path=$(printf "%b." "$1"); shift; exec git -C "${path%.}" "$@"',
          "git",
          rawPath,
          ...gitArgs,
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

// Keep registration bytes intact and ignore any repository inherited from a hook.
export function inspectGit(cwd: string, args: string[]): Buffer {
  return runGit(cwd, args);
}

export function gitDirAtRawPath(path: Buffer): Buffer {
  // The child process API accepts string arguments. Pass the bytes as octal
  // data to a fixed POSIX shell command, preserving final newlines with a sentinel.
  let octal = "";
  for (const byte of path) octal += "\\0" + byte.toString(8).padStart(3, "0");
  return runGit(process.cwd(), ["rev-parse", "--absolute-git-dir"], octal);
}
