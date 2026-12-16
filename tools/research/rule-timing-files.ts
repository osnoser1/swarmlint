import { lstatSync } from "node:fs";
import path from "node:path";

import { gitFiles } from "../git.ts";

type Inspect = (cwd: string, args: string[]) => Promise<string>;

export async function lintFiles(
  cwd: string,
  control: string,
  toggled: string,
  inspect: Inspect,
): Promise<{ files: string[]; paths: string[] }> {
  const tracked = gitFiles(cwd)
    .filter((file) => lstatSync(path.join(cwd, file), { throwIfNoEntry: false })?.isFile() === true)
    .map((file) => `./${file}`)
    .sort();
  if (tracked.length === 0)
    throw new Error("No tracked files selected. Point --dir at a source directory.");

  async function discover(paths: string[]): Promise<{ files: string[]; split: boolean }> {
    try {
      return { files: await debugFiles(cwd, control, paths, inspect), split: false };
    } catch (error) {
      // Keep the whole argument list unless the OS actually rejects it.
      const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
      if (code !== "E2BIG" && !(process.platform === "win32" && code === "ENAMETOOLONG")) {
        throw error;
      }
      const middle = Math.floor(paths.length / 2);
      if (middle === 0) {
        throw new Error(
          "Oxlint's arguments exceed the OS limit even for one file. Shorten the checkout path or trim the inherited environment.",
          { cause: error },
        );
      }
      const first = await discover(paths.slice(0, middle));
      const second = await discover(paths.slice(middle));
      return { files: first.files.concat(second.files), split: true };
    }
  }

  const { files, split } = await discover(tracked);
  files.sort();
  if (files.length === 0) {
    throw new Error("No lintable files selected. Check --dir and the config's ignore patterns.");
  }
  if (split) await verifyDirectoryScope(cwd, control, toggled, files, inspect);
  return { files, paths: split ? ["."] : files.map((file) => `./${file}`) };
}

export async function verifyDirectoryScope(
  cwd: string,
  control: string,
  toggled: string,
  files: string[],
  inspect: Inspect,
): Promise<void> {
  const expected = new Set(files);
  for (const config of [control, toggled]) {
    const walked = new Set((await debugFiles(cwd, config, ["."], inspect)).sort());
    const added = walked.values().find((file) => !expected.has(file));
    const omitted = files.find((file) => !walked.has(file));
    const differences = [];
    if (added !== undefined) differences.push(`adds ${JSON.stringify(added)}`);
    if (omitted !== undefined) differences.push(`skips ${JSON.stringify(omitted)}`);
    if (differences.length > 0) {
      throw new Error(
        `The explicit file list exceeds the OS argument limit and directory traversal ${differences.join(" and ")}. Point --dir at a smaller source directory.`,
      );
    }
  }
}

async function debugFiles(
  cwd: string,
  config: string,
  paths: string[],
  inspect: Inspect,
): Promise<string[]> {
  return (
    await inspect(cwd, [
      "--debug",
      "files",
      "--disable-nested-config",
      "--no-error-on-unmatched-pattern",
      "-c",
      config,
      "--",
      ...paths,
    ])
  )
    .split(/\r?\n/u)
    .filter(Boolean);
}
