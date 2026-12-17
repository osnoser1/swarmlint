import { resolve } from "node:path";

// scriptc sets argv[0] to its runtime name and execPath to the real binary,
// including when invoked through the evidence alias.
export function pruneEntry(runtime = process.argv[0], executable = process.execPath): string[] {
  return runtime === "scriptc"
    ? [executable]
    : [executable, resolve(import.meta.dirname, "..", "cli.js")];
}
