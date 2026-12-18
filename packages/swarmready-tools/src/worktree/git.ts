import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";

import { readOptional } from "../shared/files.ts";
import { shellQuote } from "../shared/output.ts";
import {
  flockProgram,
  gitProgramPath,
  inspectionPath,
  scannerProgram,
  programPath,
  runtimeProgram,
  shellProgram,
  type GitProgram,
  type ResolvedProgram,
} from "./git-program.ts";
import { withoutWitnessContext, type HelperWitnessLaunch } from "./witness-context.ts";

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

export type GitInspection = (
  cwd: string,
  args: string[],
  ceiling?: string,
) => Buffer | Promise<Buffer>;
export type RemoteLookup = (cwd: string, args: string[], timeout: number) => Promise<Buffer>;
export type DiscoveryQuery = "registrations" | "common-dir";

// ceiling: Git does not look in or above this directory for a repository.
export function inspectGit(
  program: GitProgram,
  cwd: string,
  args: string[],
  ceiling?: string,
): Promise<Buffer> {
  return inspectGitInput(program, cwd, args, "", ceiling);
}
export function inspectGitInput(
  program: GitProgram,
  cwd: string,
  args: string[],
  input: string,
  ceiling?: string,
): Promise<Buffer> {
  return readGit(program, cwd, args, input, false, ceiling);
}

export async function discoverGit(
  program: GitProgram | undefined,
  repo: string,
  caller: string,
  query: DiscoveryQuery,
  runner?: GitInspection,
): Promise<Buffer> {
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

function discoverUnconfirmed(caller: string, repo: string, args: string[]): Promise<Buffer> {
  return run(
    shellProgram(),
    ["-c", 'exec git "$@"', "git", ...settings, ...checkoutSettings, "-C", repo, ...args],
    inspectionTimeout,
    environment(false),
    caller,
  );
}

// The parent of a physical checkout. Git splits the variable on colons.
export function checkoutCeiling(target: string): string {
  const parent = dirname(target);
  if (!isAbsolute(target) || parent === target || parent.includes(":"))
    throw new Error("No Git ceiling above " + target);
  return parent;
}

export function superviseNode(
  node: ResolvedProgram,
  source: string,
  data: string[],
  timeout = inspectionTimeout,
): Promise<Buffer> {
  return run(
    shellProgram(),
    [
      "-c",
      'exec /usr/bin/env -i -- LC_ALL=C "$@"',
      "identity",
      programPath(node),
      "-e",
      source,
      "--",
      ...data,
    ],
    timeout,
    { LC_ALL: "C" },
    "/",
    { rejectStderr: true },
  );
}

export function superviseIdentity(
  node: ResolvedProgram,
  git: GitProgram,
  source: string,
  data: string[],
): Promise<Buffer> {
  return superviseNode(node, source, [Buffer.from(gitProgramPath(git)).toString("hex"), ...data]);
}

// This prelude runs in the supervised worker. Its caller decodes and checks
// the absolute program argument before binding the launcher to that file.
export const workerProcess = String.raw`"use strict";
function gitLauncher(program) {
  const { spawnSync } = require("node:child_process");
  return (args, options) => spawnSync(program, args, options);
}
`;

export function transportConfig(program: GitProgram, cwd: string, args: string[]): Promise<Buffer> {
  return readGit(program, cwd, args, "", true);
}

async function readGit(
  program: GitProgram,
  cwd: string,
  args: string[],
  input: string,
  transport: boolean,
  ceiling?: string,
) {
  gitProgramPath(program);
  return run(
    program,
    [...settings, ...checkoutSettings, ...args],
    inspectionTimeout,
    environment(transport, ceiling),
    cwd,
    {
      ...(input ? { input: Buffer.from(input) } : {}),
      rejectStderr: args.includes("--ignored"),
    },
  );
}

const groups = new Set<number>();

function killGroup(pid: number, verify = false) {
  if (!groups.delete(pid)) return false;
  let alive = false;
  try {
    if (verify) {
      process.kill(-pid, 0);
      alive = true;
    }
    process.kill(-pid, "SIGKILL");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return alive;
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

// Keep the supervisor contract unchanged. Each argument array belongs to one
// launch. Never expose environment values through the command line.
interface Launch {
  env: NodeJS.ProcessEnv;
  diagnostic?: string;
}
const launches = new WeakMap<string[], Launch>();
async function run(
  program: ResolvedProgram,
  args: string[],
  timeout: number,
  env: NodeJS.ProcessEnv,
  cwd = "/",
  options?: { input?: Buffer; rejectStderr?: boolean },
  native = process.argv[0] === "scriptc",
) {
  const path = programPath(program);
  // chdir and exec can themselves fault on a stalled mount before spawn
  // returns. Do both in a local shell after its parent has regained control.
  const direct = (path === process.execPath || path === "/bin/sh") && cwd === "/";
  const argv = direct
    ? [...args]
    : [
        "-c",
        'CDPATH=; cd -P -- "$1" || exit 1; shift; exec "$@"',
        "inspection",
        isAbsolute(cwd) ? cwd : process.cwd() + "/" + cwd,
        path,
        ...args,
      ];
  const launch: Launch = { env };
  // Only status needs a diagnostic to distinguish a failed clean filter.
  if (args.includes("status") && !native && options !== undefined) launch.diagnostic = "";
  launches.set(argv, launch);
  const { superviseProcess } = await import("./supervise-process.ts");
  const output = await superviseProcess(
    direct ? program : shellProgram(),
    argv,
    timeout,
    native,
    options,
  );
  if (!output)
    throw new Error(
      launch.diagnostic !== undefined && launch.diagnostic !== ""
        ? launch.diagnostic
        : "Inspection failed or exceeded its deadline",
    );
  return output;
}

export async function adapter(
  program: ResolvedProgram,
  args: string[],
  timeout: number,
  native = process.argv[0] === "scriptc",
): Promise<unknown> {
  const deadline = performance.now() + timeout;
  const result = await withoutWitnessContext(() =>
    run(
      program,
      args,
      deadline - performance.now(),
      { ...callerEnvironment(), GIT_OPTIONAL_LOCKS: "0" },
      process.cwd(),
      undefined,
      native,
    ),
  );
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result));
  if (performance.now() >= deadline) throw new Error("Ownership inspection exceeded its deadline");
  return parsed;
}

export const ioFlag = "--worktree-read";
type Read = "mounts" | "program" | "record" | "real" | "storage" | "identity" | "paths" | "inodes";
// Node runs this same function inline. Keep its dependencies limited to the
// injected builtins so source and compiled workers need no module loader.
function readOutside([op, path, search]: string[]): string {
  if (path === undefined || path === "") throw new Error("Missing inspection path");
  if (op === "program") {
    for (const dir of path.includes("/") ? [""] : (search ?? "").split(":")) {
      const candidate = path.includes("/") ? path : dir + "/" + path;
      if (!isAbsolute(path.includes("/") ? path : dir)) break;
      try {
        accessSync(candidate, constants.X_OK);
        if (statSync(candidate).isFile()) return candidate;
      } catch (error) {
        if (
          !["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw error;
      }
    }
    return "";
  }
  if (op === "mounts") return readFileSync("/proc/self/mountinfo", "latin1");
  if (op === "paths" || op === "inodes") {
    const paths: unknown = JSON.parse(path);
    if (!Array.isArray(paths)) throw new Error("Invalid path list");
    return JSON.stringify(
      paths.map((item: unknown) => {
        if (typeof item !== "string") throw new Error("Invalid path");
        try {
          return readOutside([op === "paths" ? "real" : "identity", item]);
        } catch {
          return null;
        }
      }),
    );
  }
  if (op === "real")
    return new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(
      realpathSync.native(path, { encoding: "buffer" }),
    );
  if (op === "identity") {
    const current = statSync(path, { bigint: true });
    return String(current.dev) + ":" + String(current.ino);
  }
  if (op !== "storage") throw new Error("Unknown inspection");
  const tail: string[] = [];
  let parent = path;
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    tail.unshift(basename(parent));
    parent = dirname(parent);
  }
  return resolve(realpathSync(parent), ...tail);
}
export function writeOutside(args: string[]): void {
  if (args[1] === undefined || args[1] === "") throw new Error("Missing inspection path");
  const result = args[0] === "record" ? (readOptional(args[1]) ?? "") : readOutside(args);
  process.stdout.write(JSON.stringify(result));
}
function reader(): string {
  return `"use strict";
const {accessSync, constants, lstatSync, readFileSync, realpathSync, statSync}=require("node:fs");
const {basename, dirname, isAbsolute, resolve}=require("node:path");
const writeOutside=${Function.prototype.toString.call(readOutside)};
const [url,op,path,search]=process.argv.slice(1);
if(op==="record"){
  const file=new URL(url.endsWith(".ts")?"../shared/files.ts":"../shared/files.js",url);
  import(file).then(({readOptional})=>process.stdout.write(JSON.stringify(readOptional(path)??"")));
}else{
  process.stdout.write(JSON.stringify(writeOutside([op,path,search])));
}`;
}
export async function outside(op: Read, path: string, search = ""): Promise<string> {
  const data = [op, path, search];
  const args =
    process.argv[0] === "scriptc"
      ? [ioFlag, ...data]
      : ["-e", reader(), "--", import.meta.url, ...data];
  const bytes = await run(runtimeProgram(), args, inspectionTimeout, { LC_ALL: "C" });
  const value: unknown = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
  if (typeof value !== "string") throw new Error("Invalid inspection result");
  return value;
}

export async function outsideBatch(
  op: "paths" | "inodes",
  paths: string[],
): Promise<(string | null)[]> {
  const result: unknown = JSON.parse(await outside(op, JSON.stringify(paths)));
  if (
    !Array.isArray(result) ||
    result.length !== paths.length ||
    result.some((v: unknown) => v !== null && typeof v !== "string")
  )
    throw new Error("Incomplete path inspection");
  return result as (string | null)[];
}

function transport(
  program: ResolvedProgram,
  args: string[],
  cwd: string,
  timeout: number,
  env: NodeJS.ProcessEnv,
) {
  return withoutWitnessContext(() => run(program, args, timeout, env, cwd));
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

export async function inspectRemote(
  program: GitProgram,
  cwd: string,
  args: string[],
  timeout: number,
): Promise<Buffer> {
  return transport(
    program,
    [...settings, ...remoteSettings(gitProgramPath(program)), ...args],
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

// Only the supervised process scanner resolves container paths here. Keep
// the original filesystem error code for the socket diagnostic.
export function scanRealpath(path: string): string {
  return realpathSync.native(path);
}

// Only the supervised process scanner uses synchronous system tools.
export function scanTool(
  name: Parameters<typeof scannerProgram>[0],
  args: string[],
  timeout: number,
): ReturnType<typeof observe> {
  return observe(scannerProgram(name), args, timeout);
}

export function observe(
  exe: ResolvedProgram,
  args: string[],
  timeout: number,
): { pid: number; output: string } {
  const result = spawnSync(programPath(exe), args, {
    killSignal: "SIGKILL",
    timeout,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: limit,
    env: { ...callerEnvironment(), GIT_OPTIONAL_LOCKS: "0" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Inspection command failed");
  return {
    pid: result.pid,
    output: new TextDecoder("utf8", { fatal: true }).decode(result.stdout),
  };
}

// Resolve flock strictly from fixed system locations, never PATH.
export function resolveFlock(
  candidates: readonly ("/usr/bin/flock" | "/bin/flock")[] = ["/usr/bin/flock", "/bin/flock"],
): ResolvedProgram | undefined {
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return flockProgram(candidate);
    } catch {
      // Try the next fixed path.
    }
  }
  return undefined;
}

export type FlockOutcome = "ok" | "busy" | "error";

// Run a non-blocking flock(2) operation against an already-open descriptor
// passed on fd 1 so the 3-slot stdio tuple works in both Node and scriptc.
export function flockFd(
  program: ResolvedProgram,
  fd: number,
  mode: "shared" | "exclusive",
  timeoutMs = inspectionTimeout,
): Promise<FlockOutcome> {
  const path = programPath(program);
  if (!Number.isInteger(fd) || fd < 0 || !(timeoutMs > 0) || timeoutMs > 2147483647)
    return Promise.resolve("error");
  const args = mode === "shared" ? ["-s", "-n", "1"] : ["-n", "1"];
  return new Promise<FlockOutcome>((resolve) => {
    let settled = false;
    let child: ChildProcess;
    try {
      child = spawn(path, args, {
        cwd: "/",
        env: { LC_ALL: "C" },
        stdio: ["ignore", fd, "ignore"],
      });
    } catch {
      resolve("error");
      return;
    }
    const finish = (outcome: FlockOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already exited child.
      }
      child.unref();
      finish("error");
    }, timeoutMs);
    child.once("error", () => finish("error"));
    child.once("exit", (code, signal) => {
      if (signal !== null) finish("error");
      else if (code === 0) finish("ok");
      else if (code === 1) finish("busy");
      else finish("error");
    });
  });
}

export function launchObserver(
  executable: ResolvedProgram,
  args: string[],
  output: number | "pipe",
  input = false,
  rejectStderr = false,
  witness?: HelperWitnessLaunch & { readonly keepLockEnv?: boolean },
): { child: ChildProcess; stop: () => boolean } {
  const path = programPath(executable);
  const launch = launches.get(args);
  const baseEnv = launch?.env ?? { LC_ALL: "C", PATH: inspectionPath };
  const env =
    witness?.keepLockEnv === true ? { ...baseEnv, SWARMREADY_WITNESS_LOCK: witness.file } : baseEnv;
  const spawnPath = witness === undefined ? path : programPath(witness.flock);
  const spawnArgs = witness === undefined ? args : ["-n", "-F", "--", witness.file, path, ...args];
  // scriptc requires literal stdin and stderr slots.
  let child: ChildProcess;
  if (output !== "pipe")
    child = spawn(spawnPath, spawnArgs, {
      cwd: "/",
      env,
      detached: true,
      stdio: ["ignore", output, "ignore"],
    });
  else if (input) {
    child = rejectStderr
      ? spawn(spawnPath, spawnArgs, {
          cwd: "/",
          env,
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn(spawnPath, spawnArgs, {
          cwd: "/",
          env,
          detached: true,
          stdio: ["pipe", "pipe", "ignore"],
        });
  } else
    child =
      rejectStderr || launch?.diagnostic !== undefined
        ? spawn(spawnPath, spawnArgs, {
            cwd: "/",
            env,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
          })
        : spawn(spawnPath, spawnArgs, {
            cwd: "/",
            env,
            detached: true,
            stdio: ["ignore", "pipe", "ignore"],
          });
  if (launch?.diagnostic !== undefined) {
    child.stderr?.on("error", () => {
      launch.diagnostic = "";
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      launch.diagnostic = ((launch.diagnostic ?? "") + chunk.toString()).slice(-65536);
    });
  }
  const pid = child.pid;
  if (pid !== undefined && pid > 1) groups.add(pid);
  return { child, stop: () => pid !== undefined && killGroup(pid, output !== "pipe") };
}
