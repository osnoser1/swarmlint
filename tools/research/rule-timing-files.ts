import { lstatSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { gitFiles } from "../git.ts";

type Inspect = (cwd: string, args: string[]) => string;

// Leave room for the environment, fixed arguments, and argv pointers.
const pathBudget = (process.platform === "win32" ? 24 : 96) * 1024;

export function lintFiles(
  cwd: string,
  control: string,
  toggled: string,
  inspect: Inspect,
): { files: string[]; paths: string[] } {
  const tracked = gitFiles(cwd)
    .filter((file) => lstatSync(path.join(cwd, file), { throwIfNoEntry: false })?.isFile() === true)
    .sort();
  if (tracked.length === 0)
    throw new Error("No tracked files selected. Point --dir at a source directory.");

  const selected: string[] = [];
  let batch: string[] = [];
  let bytes = 0;
  let useDirectory = false;
  for (const file of tracked) {
    const arg = `./${file}`;
    const size = Buffer.byteLength(arg) + 9;
    if (bytes + size > pathBudget) {
      useDirectory = true;
      selected.push(...debugFiles(cwd, control, batch, inspect));
      batch = [];
      bytes = 0;
    }
    batch.push(arg);
    bytes += size;
  }
  selected.push(...debugFiles(cwd, control, batch, inspect));
  selected.sort();
  if (selected.length === 0) {
    throw new Error("No lintable files selected. Check --dir and the config's ignore patterns.");
  }
  if (useDirectory) verifyDirectoryScope(cwd, control, toggled, selected, inspect);
  return { files: selected, paths: useDirectory ? ["."] : selected.map((file) => `./${file}`) };
}

export function verifyDirectoryScope(
  cwd: string,
  control: string,
  toggled: string,
  files: string[],
  inspect: Inspect,
): void {
  for (const config of [control, toggled]) {
    if (!isDeepStrictEqual(debugFiles(cwd, config, ["."], inspect).sort(), files)) {
      throw new Error(
        "The file list is too large to pass explicitly and directory traversal selects different files. Use a clean checkout with no extra lintable files or point --dir at a smaller source directory.",
      );
    }
  }
}

function debugFiles(cwd: string, config: string, paths: string[], inspect: Inspect): string[] {
  return inspect(cwd, [
    "--debug",
    "files",
    "--disable-nested-config",
    "--no-error-on-unmatched-pattern",
    "-c",
    config,
    "--",
    ...paths,
  ])
    .split(/\r?\n/u)
    .filter(Boolean);
}
