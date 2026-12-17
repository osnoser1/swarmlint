import { accessSync, constants, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";

declare const resolved: unique symbol;
export type ResolvedProgram = string & { readonly [resolved]: true };

function absoluteProgram(path: string): ResolvedProgram | undefined {
  if (!isAbsolute(path)) return undefined;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile() ? (path as ResolvedProgram) : undefined;
  } catch {
    return undefined;
  }
}

// A relative or empty entry before a match makes the selection depend on
// the working directory. Preserve each absolute spelling through exec.
export function resolveProgram(name: "git" | "gh"): ResolvedProgram | undefined {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!isAbsolute(dir)) return undefined;
    const candidate = absoluteProgram(dir + "/" + name);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

export function gitProgram(): ResolvedProgram | undefined {
  return resolveProgram("git");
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
