import type { GitInspection } from "./git.ts";

export class InvalidFilter extends Error {}

export interface TreeConfig {
  sparse: boolean;
  storage: string;
  overrides: string[];
}

// The pinned fsmonitor setting guarantees a match even without repository options.
// Read each linked checkout separately so config.worktree and includes apply.
export async function readTreeConfig(git: GitInspection, target: string): Promise<TreeConfig> {
  const bytes = await git(target, [
    "config",
    "--null",
    "--path",
    "--get-regexp",
    "^(core\\.(fsmonitor|sparsecheckout)|lfs\\.storage|filter\\..*\\.(clean|process))$",
  ]);
  let config: string;
  try {
    config = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new InvalidFilter("Cannot decode Git configuration");
  }
  const drivers = new Set<string>();
  let sparse = false,
    storage = "";
  for (const record of config.split("\0")) {
    if (!record) continue;
    const end = record.indexOf("\n");
    const key = end < 0 ? record : record.slice(0, end);
    const value = end < 0 ? "true" : record.slice(end + 1);
    if (key === "core.sparsecheckout") sparse = /^(true|yes|on|1)$/iu.test(value);
    else if (key === "lfs.storage") storage = value;
    else if (key.startsWith("filter.")) {
      if (key.includes("=")) throw new InvalidFilter("Cannot override filter name");
      drivers.add(key.slice(0, key.lastIndexOf(".")));
    }
  }
  // Even read-only status can invoke a clean filter when it rehashes stale entries.
  // A driver added concurrently after this snapshot can still run during status.
  const overrides: string[] = [];
  for (const driver of drivers)
    overrides.push(
      "-c",
      driver + ".clean=",
      "-c",
      driver + ".process=",
      "-c",
      driver + ".required=false",
    );
  return { sparse, storage, overrides };
}
