import { AsyncLocalStorage } from "node:async_hooks";
import { basename, isAbsolute } from "node:path";

import { ToolError } from "../shared/output.ts";
import { supportedRuntime } from "./runtime.ts";

const resolved = Symbol("resolved");
export type ResolvedProgram = { readonly [resolved]: true };
const programs = new WeakMap<ResolvedProgram, string>();

function issue(path: string): ResolvedProgram {
  const handle = Object.freeze({ [resolved]: true } as const);
  programs.set(handle, path);
  return handle;
}

export function programPath(program: ResolvedProgram): string {
  const path = programs.get(program);
  if (path === undefined) throw new Error("Use a resolver-issued program.");
  return path;
}

async function findProgram(name: string, path = process.env.PATH ?? "") {
  const { outside } = await import("./git.ts");
  const found = await outside("program", name, path);
  return found ? issue(found) : undefined;
}
export function scannerProgram(name: "getfacl" | "/bin/ps" | "/usr/sbin/lsof"): ResolvedProgram {
  if (!["getfacl", "/bin/ps", "/usr/sbin/lsof"].includes(name)) throw new Error("Unknown scanner");
  return issue(name === "getfacl" ? "/usr/bin/getfacl" : name);
}

export function resolveProgram(name: string, path?: string): Promise<ResolvedProgram | undefined> {
  if (basename(name) === "git") throw new Error("Use the Git selection from inventory.");
  return findProgram(name, path);
}

// Share the pass across module copies, but keep each issuer's WeakMap private.
// A missing selection is a result too. Never retry it after PATH changes.
type Selection = { readonly program: ResolvedProgram | undefined };
const key = Symbol.for("@swarm-ax/swarmready-tools/worktree/git-selection");
const registry = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<Selection> };
const selection = (registry[key] ??= new AsyncLocalStorage<Selection>());

export async function withGitSelection<T>(run: () => T | Promise<T>): Promise<T> {
  if (selection.getStore() !== undefined) return run();
  let program: ResolvedProgram | undefined;
  try {
    program = await findProgram("git");
  } catch {
    throw new ToolError(
      "WORKTREE_DISCOVERY",
      "Git selection failed or exceeded its deadline. Keep all checkouts.",
      "Run command -v git and check each directory on PATH.",
    );
  }
  return selection.run({ program }, run);
}

export function gitProgram(): ResolvedProgram | undefined {
  return selection.getStore()?.program;
}

export const inspectionPath = "/usr/bin:/bin";

// Re-entry runs the current executable, including the packaged CLI. Never
// search PATH for the runtime or add a filesystem probe before supervision.
export function runtimeProgram(): ResolvedProgram {
  if (!isAbsolute(process.execPath)) throw new Error("Use an absolute runtime path.");
  return issue(process.execPath);
}

// The native build cannot interpret the worker text. Use the shared runtime
// predicate, so a real Node.js named nodejs passes and Bun named node fails.
export function nodeProgram(): ResolvedProgram | undefined {
  return supportedRuntime() ? runtimeProgram() : undefined;
}

export function shellProgram(): ResolvedProgram {
  return issue("/bin/sh");
}

export function requireProgram(program: ResolvedProgram | undefined): ResolvedProgram {
  if (program === undefined) throw new Error("Use an executable in an absolute PATH prefix.");
  return program;
}
