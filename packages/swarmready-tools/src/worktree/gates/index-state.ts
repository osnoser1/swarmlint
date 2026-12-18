import { lstatSync } from "node:fs";
import { join } from "node:path";

import { readOptional } from "../../shared/files.ts";
import { requireProgram } from "../git-program.ts";
import { checkoutCeiling, inspectGitInput } from "../git.ts";
import { treeGate } from "../tree.ts";

export const gate = treeGate(61, ["hidden-index-edits", "nested-repository"], async (context) => {
  const { git, program, admin, target, command, treeConfig } = context;
  // Read stored bits before sparse checkout clears skip-worktree for present files.
  const entries = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(
      await git(target, ["-c", "core.sparseCheckout=false", "ls-files", "-v", "--stage", "-z"]),
    )
    .split("\0");
  const hidden = {
    reason: "hidden-index-edits",
    next: command + " -c core.sparseCheckout=false ls-files -v --stage",
  };
  const included: string[] = [],
    skipped: string[] = [];
  for (const record of entries) {
    if (!record) continue;
    if (record.startsWith("160000 ", 2))
      return { reason: "nested-repository", next: command + " ls-files --stage" };
    const name = record.slice(record.indexOf("\t") + 1);
    if (record.startsWith("S ")) skipped.push(name);
    else if (record.startsWith("H ")) included.push(name);
    else return hidden;
  }
  if (!skipped.length) {
    context.sparseSkipWorktree = [];
    return undefined;
  }
  if (!treeConfig.sparse || (readOptional(join(admin, "info", "sparse-checkout")) ?? "") === "")
    return hidden;
  for (const name of skipped) {
    if (lstatSync(join(target, name), { throwIfNoEntry: false })) return hidden;
  }
  // Git evaluates the effective cone or non-cone rules. Require an exact partition.
  const input = [...included, ...skipped, ""].join("\0");
  const expected = Buffer.from(included.map((name) => name + "\0").join(""));
  if (
    !(
      await inspectGitInput(
        requireProgram(program),
        target,
        [...treeConfig.overrides, "sparse-checkout", "check-rules", "-z"],
        input,
        checkoutCeiling(target),
      )
    ).equals(expected)
  )
    return hidden;
  context.sparseSkipWorktree = skipped;
  return undefined;
});
