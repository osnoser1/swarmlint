import { accessSync, constants, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";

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

function absoluteProgram(path: string): ResolvedProgram | undefined {
  if (!isAbsolute(path)) return undefined;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile() ? issue(path) : undefined;
  } catch {
    return undefined;
  }
}

// A relative or empty entry before a match makes the selection depend on
// the working directory. Preserve each absolute spelling through exec.
export function resolveProgram(
  name: string,
  path = process.env.PATH ?? "",
): ResolvedProgram | undefined {
  if (name.includes("/")) return absoluteProgram(name);
  if (!name) return undefined;
  for (const dir of path.split(":")) {
    if (!isAbsolute(dir)) return undefined;
    const candidate = absoluteProgram(dir + "/" + name);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

export function gitProgram(): ResolvedProgram | undefined {
  return resolveProgram("git");
}

export const inspectionPath = "/usr/bin:/bin";

// Re-entry runs the current executable, including the packaged CLI. Never
// search PATH for the runtime or add a filesystem probe before supervision.
export function runtimeProgram(): ResolvedProgram {
  if (!isAbsolute(process.execPath)) throw new Error("Use an absolute runtime path.");
  return issue(process.execPath);
}

export function nodeProgram(): ResolvedProgram | undefined {
  // The packaged native binary cannot interpret the worker text.
  return basename(process.execPath) === "node" ? absoluteProgram(process.execPath) : undefined;
}

export function shellProgram(): ResolvedProgram {
  return requireProgram(absoluteProgram("/bin/sh"));
}

export function requireProgram(program: ResolvedProgram | undefined): ResolvedProgram {
  if (program === undefined) throw new Error("Use an executable in an absolute PATH prefix.");
  return program;
}
