import { execFileSync } from "node:child_process";

// Keep registration bytes intact and ignore any repository inherited from a hook.
export function inspectGit(cwd: string, args: string[], timeout?: number): Buffer {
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
      "credential.interactive=false",
      "-c",
      "credential.helper=",
      ...args,
    ],
    {
      cwd,
      timeout: timeout ?? 2000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_ASKPASS: "",
        SSH_ASKPASS: "",
        GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o UpdateHostKeys=no",
        SSH_ASKPASS_REQUIRE: "never",
      },
    },
  );
}

export function inspectGithub(args: string[], timeout: number): string {
  return execFileSync("gh", args, {
    cwd: "/",
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
  });
}
