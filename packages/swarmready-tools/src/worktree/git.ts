import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnSyncReturns,
} from "node:child_process";
import { dirname, isAbsolute } from "node:path";

import { shellQuote } from "../shared/output.ts";
import { inspectionPath, programPath, shellProgram, type ResolvedProgram } from "./git-program.ts";

const settings = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "status.showUntrackedFiles=normal",
  "-c",
  "credential.interactive=false",
];
// Checkout inspection reads no attribute, exclude or stat preference from outside the repository.
const checkoutSettings = [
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
];
export const inspectionTimeout = 2000;
const limit = 16 * 1024 * 1024;

// Ignore repositories inherited from hooks. Only identity checks and credential
// reads need the caller's Git configuration.
function callerEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return env;
}
// No Git, SSH or credential call may prompt.
const promptless = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "false",
  SSH_ASKPASS: "false",
  SSH_ASKPASS_REQUIRE: "never",
  GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o UpdateHostKeys=no",
};
// The transport runs outside the repository and reads no configuration. Its
// nested credential fill restores the caller's global, XDG and system files,
// so checkout isolation (an XDG_CONFIG_HOME override, for example) belongs in
// environment() only.
const transportSettings = {
  ...promptless,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
function environment(readConfig: boolean, ceiling?: string) {
  const env = callerEnvironment();
  if (!readConfig) {
    env.XDG_CONFIG_HOME = "/dev/null";
    env.GIT_ATTR_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = "/dev/null";
    env.GIT_CONFIG_NOSYSTEM = "1";
  }
  if (ceiling !== undefined) env.GIT_CEILING_DIRECTORIES = ceiling;
  return {
    ...env,
    // Match config keys bytewise so invalid UTF-8 cannot hide a filter driver.
    LC_ALL: "C",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_GRAFT_FILE: "/dev/null",
    ...promptless,
  };
}

export type GitInspection = (cwd: string, args: string[], ceiling?: string) => Buffer;
export type RemoteLookup = (cwd: string, args: string[], timeout: number) => Promise<Buffer>;
export type DiscoveryQuery = "registrations" | "common-dir";

// ceiling: Git does not look in or above this directory for a repository.
export function inspectGit(
  program: ResolvedProgram,
  cwd: string,
  args: string[],
  ceiling?: string,
): Buffer {
  return inspectGitInput(program, cwd, args, "", ceiling);
}
export function inspectGitInput(
  program: ResolvedProgram,
  cwd: string,
  args: string[],
  input: string,
  ceiling?: string,
): Buffer {
  return readGit(program, cwd, args, input, false, ceiling);
}

export function discoverGit(
  program: ResolvedProgram | undefined,
  repo: string,
  caller: string,
  query: DiscoveryQuery,
  runner?: GitInspection,
): Buffer {
  const args =
    query === "registrations"
      ? ["worktree", "list", "--porcelain", "-z"]
      : ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  if (runner !== undefined) return runner(repo, args);
  if (program !== undefined) return inspectGit(program, repo, args);
  // Enumerate registrations with the caller's Git when the selection could
  // not be confirmed. Start lookup in the caller's cwd, even with --repo-dir.
  return discoverUnconfirmed(caller, repo, args);
}

function discoverUnconfirmed(caller: string, repo: string, args: string[]): Buffer {
  return execFileSync("git", [...settings, ...checkoutSettings, "-C", repo, ...args], {
    cwd: caller,
    timeout: 2000,
    maxBuffer: limit,
    input: "",
    stdio: ["pipe", "pipe", "pipe"],
    env: environment(false),
  });
}

// The parent of a physical checkout. Git splits the variable on colons.
export function checkoutCeiling(target: string): string {
  const parent = dirname(target);
  if (!isAbsolute(target) || parent === target || parent.includes(":"))
    throw new Error("No Git ceiling above " + target);
  return parent;
}

// The shell only waits for its child. On the deadline's SIGTERM it kills that
// child and exits without waiting for I/O, so a child blocked in
// uninterruptible filesystem I/O cannot hold the caller. A TERM before the
// child's PID is known is kept until it is. The child starts from an empty
// environment: no NODE_OPTIONS, preload, coverage or Git variable reaches it.
const supervisor = [
  "pid=",
  "pending=",
  'stop() { pending=1; if [ -n "$pid" ]; then kill -KILL "$pid" 2>/dev/null; exit 143; fi; }',
  "trap stop TERM",
  '/usr/bin/env -i LC_ALL=C "$@" &',
  "pid=$!",
  'if [ -n "$pending" ]; then stop; fi',
  'wait "$pid"',
].join("\n");
export type Supervised = SpawnSyncReturns<Buffer>;
export function superviseNode(
  node: ResolvedProgram,
  source: string,
  data: string[],
  timeout = 2000,
): Supervised {
  return spawnSync(
    programPath(shellProgram()),
    ["-c", supervisor, "sr1", programPath(node), "-e", source, "--", ...data],
    {
      cwd: "/",
      env: { LC_ALL: "C" },
      timeout,
      killSignal: "SIGTERM",
      maxBuffer: limit,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

export function superviseIdentity(
  node: ResolvedProgram,
  git: ResolvedProgram,
  source: string,
  data: string[],
): Supervised {
  return superviseNode(node, source, [Buffer.from(programPath(git)).toString("hex"), ...data]);
}

// This prelude runs in the supervised worker. Its caller decodes and checks
// the absolute program argument before binding the launcher to that file.
export const workerProcess = String.raw`"use strict";
function gitLauncher(program) {
  const { spawnSync } = require("node:child_process");
  return (args, options) => spawnSync(program, args, options);
}
`;

export function transportConfig(program: ResolvedProgram, cwd: string, args: string[]): Buffer {
  return readGit(program, cwd, args, "", true);
}

function readGit(
  program: ResolvedProgram,
  cwd: string,
  args: string[],
  input: string,
  transport: boolean,
  ceiling?: string,
) {
  const executable = programPath(program);
  const argv = [...settings, ...checkoutSettings, ...args];
  const env = environment(transport, ceiling);
  if (args.includes("--ignored")) {
    // ls-files can report inaccessible directories on stderr and still exit zero.
    const result = spawnSync(executable, argv, {
      cwd,
      timeout: inspectionTimeout,
      maxBuffer: limit,
      input,
      env,
      killSignal: "SIGKILL",
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (result.error) throw result.error;
    if (result.status !== 0 || result.stderr.length) throw new Error("Incomplete Git listing");
    return result.stdout;
  }
  return execFileSync(executable, argv, {
    cwd,
    timeout: inspectionTimeout,
    maxBuffer: limit,
    input,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

const groups = new Set<number>();

function killGroup(pid: number) {
  if (!groups.delete(pid)) return false;
  try {
    process.kill(-pid, "SIGKILL");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

function killGroups() {
  for (const pid of groups) {
    try {
      killGroup(pid);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
      console.error(
        "Process group " + pid + " survived (" + code + "). Stop it with: kill -KILL -- -" + pid,
      );
    }
  }
}

// Concurrent observers and the CLI share one set of handlers.
let protections = 0;
let uninstall: () => void;
// SIGHUP arrives when the terminal or SSH session closes. A transport has no
// deadline of its own once the CLI is gone.
export function protectTransports(): () => void {
  if (protections++ === 0) uninstall = installHandlers();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (--protections === 0) uninstall();
  };
}
function installHandlers() {
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => {
    function stop() {
      killGroups();
      process.kill(process.pid, signal);
    }
    process.once(signal, stop);
    return [signal, stop] as const;
  });
  process.once("exit", killGroups);
  return () => {
    for (const [signal, stop] of handlers) process.off(signal, stop);
    process.off("exit", killGroups);
  };
}

// A transport can fork ssh, upload-pack or a credential helper. A deadline
// on the immediate child alone leaves those processes running.
function transport(
  command: ResolvedProgram,
  args: string[],
  cwd: string,
  timeout: number,
  env: NodeJS.ProcessEnv,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(programPath(command), args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let pid = child.pid;
    if (pid !== undefined && pid > 1) groups.add(pid);
    const chunks: Buffer[] = [];
    let size = 0;
    let failure = "";
    function stop(reason: string) {
      if (failure !== "") return;
      failure = reason;
      clearTimeout(timer);
      try {
        if (pid !== undefined) {
          killGroup(pid);
          pid = undefined;
        }
      } catch (error) {
        reject(error);
      }
      // A descendant outside the group can retain the output pipe. Never
      // wait for its EOF to settle a failed lookup. stderr is not piped.
      child.stdout.destroy();
      reject(new Error(reason));
    }
    const timer = setTimeout(() => stop("Transport timeout"), timeout);
    // Reap any remaining group members when the leader exits. An escaped
    // writer can delay close long enough for the original PGID to be reused.
    child.on("exit", () => {
      try {
        if (pid !== undefined) {
          killGroup(pid);
          pid = undefined;
        }
      } catch (error) {
        reject(error);
      }
    });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) stop("Transport output limit");
      else chunks.push(chunk);
    });
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      if (pid !== undefined) groups.delete(pid);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (pid !== undefined) groups.delete(pid);
      if (code !== 0 || failure !== "") reject(new Error(failure || "Transport failed"));
      else resolve(Buffer.concat(chunks));
    });
  });
}
function remoteSettings(program: string): string[] {
  // Only the nested get operation may see configured credential helpers.
  // Remove the outer helper override first so fill cannot invoke itself.
  const getOnly =
    'credential.helper=!f() { if test "$1" = get; then env -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT -u GIT_CONFIG_GLOBAL -u GIT_CONFIG_NOSYSTEM ' +
    shellQuote(program) +
    " -c credential.interactive=false credential fill; else cat >/dev/null; fi; }; f";
  // Always send the URL path. The nested fill drops it unless the caller set
  // credential.useHttpPath, which the outer Git cannot read.
  return ["-c", "credential.helper=", "-c", getOnly, "-c", "credential.useHttpPath=true"];
}

export function remoteCommand(args: string[]): string {
  return [
    ...Object.entries(transportSettings).map(([key, value]) => key + "=" + shellQuote(value)),
    "git -C /",
    ...[...remoteSettings("git"), ...args].map(shellQuote),
  ].join(" ");
}

export function inspectRemote(
  program: ResolvedProgram,
  cwd: string,
  args: string[],
  timeout: number,
): Promise<Buffer> {
  return transport(
    program,
    [...settings, ...remoteSettings(programPath(program)), ...args],
    cwd,
    timeout,
    {
      ...callerEnvironment(),
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
      ...transportSettings,
    },
  );
}
export async function inspectGithub(
  program: ResolvedProgram,
  args: string[],
  timeout: number,
): Promise<string> {
  // gh reads its authentication state from the caller's HOME and XDG_CONFIG_HOME.
  return (
    await transport(program, args, "/", timeout, {
      ...callerEnvironment(),
      GIT_TERMINAL_PROMPT: "0",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
    })
  ).toString();
}

// Run read-only inspection adapters without a shell. Discard stderr and bound output and runtime.
export function observe(
  exe: ResolvedProgram,
  args: string[],
  timeout: number,
): { pid: number; output: string } {
  const result = spawnSync(programPath(exe), args, {
    killSignal: "SIGKILL",
    timeout,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
    env: { ...callerEnvironment(), GIT_OPTIONAL_LOCKS: "0" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Inspection command failed");
  return {
    pid: result.pid,
    output: new TextDecoder("utf8", { fatal: true }).decode(result.stdout),
  };
}

export function launchObserver(
  executable: ResolvedProgram,
  args: string[],
  output: number | "pipe",
  input = false,
  rejectStderr = false,
): { child: ChildProcess; stop: () => boolean } {
  const path = programPath(executable);
  const env = { LC_ALL: "C", PATH: inspectionPath };
  // scriptc requires literal stdin and stderr slots.
  let child: ChildProcess;
  if (output !== "pipe")
    child = spawn(path, args, {
      cwd: "/",
      env,
      detached: true,
      stdio: ["ignore", output, "ignore"],
    });
  else if (input) {
    child = rejectStderr
      ? spawn(path, args, { cwd: "/", env, detached: true, stdio: ["pipe", "pipe", "pipe"] })
      : spawn(path, args, { cwd: "/", env, detached: true, stdio: ["pipe", "pipe", "ignore"] });
  } else
    child = rejectStderr
      ? spawn(path, args, { cwd: "/", env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
      : spawn(path, args, { cwd: "/", env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const pid = child.pid;
  if (pid !== undefined && pid > 1) groups.add(pid);
  return { child, stop: () => pid !== undefined && killGroup(pid) };
}
