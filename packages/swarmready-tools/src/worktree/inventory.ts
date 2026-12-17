import { realpathSync } from "node:fs";

import { inspectGit } from "../shared/git.ts";
import { shellQuote, ToolError } from "../shared/output.ts";
import type { Options, Context } from "./gate.ts";
import { gates } from "./gates.generated.ts";
import { validPolicy } from "./gates/protected-branch.ts";
import { canonicalCheckout } from "./identity.ts";
import { registrations, type Registration } from "./registrations.ts";

function inspect(context: Context) {
  try {
    for (const gate of gates) {
      const result = gate.check(context);
      if (result) return result;
    }
    return { reason: "inspection-incomplete", next: context.next };
  } catch {
    return { reason: "unreadable-git-identity", next: context.next };
  }
}

type Verdict = Pick<Registration, "id" | "path" | "branch" | "head"> & {
  verdict: "keep";
  reason: string;
  next: string;
};
export function inventory(options: Options, git = inspectGit): Verdict[] {
  const { repo } = options;
  const next = "git -C " + shellQuote(repo) + " worktree list --porcelain";
  try {
    const entries = registrations(git(repo, ["worktree", "list", "--porcelain", "-z"]));
    const common = realpathSync(
      git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .toString()
        .replace(/\n$/u, ""),
    );
    const effective = { ...options, cwd: realpathSync(options.cwd) };
    if (!validPolicy(effective, git)) delete effective.defaultBranch;
    return entries.map((entry) => {
      let canonical: string | undefined;
      const target = () => (canonical ??= canonicalCheckout(entry.path));
      const { id, path, head, branch } = entry;
      return {
        id,
        path,
        head,
        branch,
        verdict: "keep" as const,
        ...inspect({ entry, options: effective, common, git, target, next }),
      };
    });
  } catch {
    throw new ToolError("WORKTREE_DISCOVERY", "Could not read Git registrations.", next);
  }
}
