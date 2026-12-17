import { realpathSync, readdirSync } from "node:fs";

import { shellQuote, ToolError } from "../shared/output.ts";
import type { Options, Context } from "./gate.ts";
import { gates, gateFiles } from "./gates.generated.ts";
import { validPolicy, policyRetry } from "./gates/protected-branch.ts";
import { inspectGit } from "./git.ts";
import { canonicalCheckout } from "./identity.ts";
import { registrations, type Registration } from "./registrations.ts";

export function contract(): {
  version: number;
  capabilities: string[];
  reasons: string[];
  invalidUtf8: string;
} {
  return {
    version: 1,
    capabilities: ["inventory"],
    reasons: ["inspection-incomplete", ...gates.flatMap((gate) => gate.reasons)].sort(),
    invalidUtf8: "bytes:<hex>",
  };
}

export function checkIndex(): void {
  // Builds regenerate the static imports. Direct source runs can outlive a branch switch.
  if (!import.meta.url.endsWith(".ts")) return;
  const files = readdirSync(import.meta.dirname + "/gates")
    .filter((file) => file.endsWith(".ts"))
    .sort();
  if (gates.length !== files.length || JSON.stringify(files) !== JSON.stringify(gateFiles))
    throw new ToolError(
      "WORKTREE_GATE_INDEX",
      "Worktree gate index is stale.",
      "Run node packages/swarmready-tools/registry.ts from the repository root.",
    );
}

function inspect(context: Context) {
  for (const gate of gates) {
    const result = gate.check(context);
    if (result) return result;
  }
  return { reason: "inspection-incomplete", next: "swarmready worktree contract --json" };
}

type Verdict = Pick<Registration, "id" | "path" | "branch" | "head"> & {
  verdict: "keep";
  reason: string;
  next: string;
};

function resolveTargets(entries: Registration[]) {
  const seen = new Set<string>();
  const shared = new Set<string>();
  const targets = entries.map((entry) => {
    if (!entry.locked && !entry.pathValid) return undefined;
    try {
      const target = entry.locked ? entry.lockedTarget : canonicalCheckout(entry.path);
      if (target === undefined) return undefined;
      if (seen.has(target)) shared.add(target);
      seen.add(target);
      return target;
    } catch {
      return undefined;
    }
  });
  return { targets, shared };
}

export function inventory(options: Options, git = inspectGit): Verdict[] {
  const { repo } = options;
  const gitRepo = "git -C " + shellQuote(repo);
  let entries: Registration[];
  let common: string;
  try {
    entries = registrations(git(repo, ["worktree", "list", "--porcelain", "-z"]));
    common = realpathSync(
      git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .toString()
        .replace(/\n$/u, ""),
    );
  } catch {
    throw new ToolError(
      "WORKTREE_DISCOVERY",
      "Could not read Git registrations.",
      gitRepo + " worktree list --porcelain",
    );
  }
  const effective = { ...options, cwd: realpathSync(options.cwd) };
  if (!validPolicy(effective, git)) delete effective.defaultBranch;
  const retry = policyRetry(effective);
  const { targets, shared } = resolveTargets(entries);
  const registeredPaths = [
    ...entries.filter((e) => e.pathValid).map((e) => e.path),
    ...targets.filter((t) => t !== undefined),
  ];
  return entries.map((entry, index) => {
    const target = targets[index];
    const sharedTarget = target !== undefined && shared.has(target);
    const { id, path, head, branch } = entry;
    return {
      id,
      path,
      head,
      branch,
      verdict: "keep",
      ...inspect({
        entry,
        options: effective,
        common,
        git,
        target,
        sharedTarget,
        registeredPaths,
        gitRepo,
        retry,
      }),
    };
  });
}
