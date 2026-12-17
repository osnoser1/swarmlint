import { execFileSync, spawn } from "node:child_process";

const settings = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "status.showUntrackedFiles=normal",
  "-c",
  "credential.interactive=false",
];
const limit = 16 * 1024 * 1024;

// Ignore repositories inherited from hooks. Only transport and its identity checks
// need the caller's Git configuration (including private credential helpers).
function environment(transport: boolean) {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  if (!transport) {
    env.GIT_CONFIG_GLOBAL = "/dev/null";
    env.GIT_CONFIG_NOSYSTEM = "1";
  }
  return {
    ...env,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_GRAFT_FILE: "/dev/null",
    GIT_ASKPASS: "false",
    SSH_ASKPASS: "false",
    SSH_ASKPASS_REQUIRE: "never",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o UpdateHostKeys=no",
  };
}

export function inspectGit(cwd: string, args: string[]): Buffer {
  return inspectGitInput(cwd, args, "");
}
export function inspectGitInput(cwd: string, args: string[], input: string): Buffer {
  return readGit(cwd, args, input, false);
}

export function transportConfig(cwd: string, args: string[]): Buffer {
  return readGit(cwd, args, "", true);
}

function readGit(cwd: string, args: string[], input: string, transport: boolean) {
  return execFileSync("git", [...settings, ...args], {
    cwd,
    timeout: 2000,
    maxBuffer: limit,
    input,
    stdio: ["pipe", "pipe", "pipe"],
    env: environment(transport),
  });
}

// A transport can fork ssh, upload-pack or a credential helper. A deadline
// on the immediate child alone leaves those processes running.
function transport(
  command: string,
  args: string[],
  cwd: string,
  timeout: number,
  env: NodeJS.ProcessEnv,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure = "";
    function stop(reason: string) {
      if (failure !== "") return;
      failure = reason;
      const pid = child.pid;
      if (pid !== undefined && pid > 1) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") reject(error);
        }
      }
    }
    const timer = setTimeout(() => stop("Transport timeout"), timeout);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) stop("Transport output limit");
      else chunks.push(chunk);
    });
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || failure !== "") reject(new Error(failure || "Transport failed"));
      else resolve(Buffer.concat(chunks));
    });
  });
}
export function inspectRemote(cwd: string, args: string[], timeout: number): Promise<Buffer> {
  return transport("git", [...settings, ...args], cwd, timeout, environment(true));
}
export async function inspectGithub(args: string[], timeout: number): Promise<string> {
  return (
    await transport("gh", args, "/", timeout, {
      ...environment(false),
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
    })
  ).toString();
}
