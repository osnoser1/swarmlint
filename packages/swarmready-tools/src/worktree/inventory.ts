import { realpathSync, readdirSync } from "node:fs";

import { shellQuote, ToolError } from "../shared/output.ts";
import type { Options, Context, Failure, Pass } from "./gate.ts";
import { gates, gateFiles } from "./gates.generated.ts";
import { validPolicy, policyRetry } from "./gates/protected-branch.ts";
import { inspectGit } from "./git.ts";
import { canonicalCheckout } from "./identity.ts";
import { processObservation } from "./observation.ts";
import { ownershipPass } from "./ownership.ts";
import { registrations, type Registration } from "./registrations.ts";
import { hasUserinfo } from "./remote-url.ts";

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

// Only verified candidates reach the next gate. Share a pass across bounded
// groups so every remote sees all required patterns in a single lookup.
async function inspect(contexts: Context[]) {
  const failures = new Map<Context, Failure>();
  let remaining = contexts;
  for (const gate of gates) {
    const pass: Pass = { candidates: remaining };
    for (let i = 0; i < remaining.length; i += 5) {
      const group = remaining.slice(i, i + 5);
      await Promise.all(
        group.map(async (context) => {
          const failure = await gate.check(context, pass);
          if (failure) failures.set(context, failure);
        }),
      );
    }
    remaining = remaining.filter((c) => !failures.has(c));
  }
  return failures;
}

type Verdict = Pick<Registration, "id" | "path" | "branch" | "head"> & {
  ownership: Context["ownership"]["mode"];
  verdict: "keep";
  reason: string;
  next: string;
};

function resolveTargets(entries: Registration[]) {
  const seen = new Set<string>();
  const shared = new Set<string>();
  const targets = entries.map((entry) => {
    if (!entry.pathValid) return undefined;
    try {
      const target = canonicalCheckout(entry.path);
      if (seen.has(target)) shared.add(target);
      seen.add(target);
      return target;
    } catch {
      return undefined;
    }
  });
  return { targets, shared };
}

export async function inventory(options: Options, runner?: typeof inspectGit): Promise<Verdict[]> {
  const git = runner ?? inspectGit;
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
  const ownership = ownershipPass(options, entries.find((entry) => entry.head)?.head.length ?? 0);
  const processes = processObservation(options.processes);
  const effective = { ...options, cwd: realpathSync(options.cwd) };
  if (!validPolicy(effective, git)) delete effective.defaultBranch;
  const retry = policyRetry(effective);
  const { targets, shared } = resolveTargets(entries);
  const registeredPaths = [
    ...entries.filter((e) => e.pathValid).map((e) => e.path),
    ...targets.filter((t) => t !== undefined),
  ];
  const contexts = entries.map((entry, index): Context => {
    const target = targets[index];
    const sharedTarget = target !== undefined && shared.has(target);
    return {
      ownership,
      processes,
      entry,
      options: effective,
      common,
      git,
      target,
      sharedTarget,
      registeredPaths,
      gitRepo,
      retry,
    };
  });
  const failures = await inspect(contexts);
  return contexts.map((context) => {
    const { id, path, head, branch } = context.entry;
    const failure = failures.get(context);
    const next = failure?.next ?? "swarmready worktree contract --json";
    return {
      id,
      path,
      head,
      branch,
      ownership: ownership.mode,
      verdict: "keep",
      reason: failure?.reason ?? "inspection-incomplete",
      next: hasUserinfo(next) ? "swarmready help worktree" : next,
    };
  });
}
