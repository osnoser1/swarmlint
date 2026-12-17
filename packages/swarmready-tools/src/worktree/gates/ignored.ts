import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";

import { shellQuote } from "../../shared/output.ts";
import { exported } from "../export-proof.ts";
import type { Gate, Context } from "../gate.ts";
import { inspectionTimeout } from "../git.ts";
import type { IgnoredPolicy } from "../ignored-policy.ts";
import { matches } from "../pattern.ts";

// --no-empty-directory can omit ignored files in a mixed untracked directory.
const list = ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"];
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Only prune when a literal prefix covers every descendant and no other
// classification can overlap. A leading wildcard always requires inspection.
function disposableTree(prefix: string, policy: IgnoredPolicy) {
  const possible = (pattern: string) => {
    const literal = pattern.split("*", 1)[0] ?? "";
    return prefix.startsWith(literal) || literal.startsWith(prefix);
  };
  return (
    policy.disposable?.some(
      (pattern) =>
        pattern.indexOf("*") === pattern.length - 1 && prefix.startsWith(pattern.slice(0, -1)),
    ) === true &&
    policy.evidence?.some(possible) !== true &&
    policy.copiedConfig?.some(possible) !== true
  );
}

export const gate = {
  order: 80,
  reasons: [
    "ambiguous-ignored",
    "unknown-ignored-limit",
    "evidence-export-proof",
    "ignored-inspection-failed",
  ],
  async check({
    target,
    git,
    options,
    entry,
  }: Pick<Context, "target" | "git" | "options"> & { entry: { path: string } }) {
    const policy = options.ignored ?? {};
    const command =
      "git -C " + shellQuote(entry.path) + " -c core.excludesFile=/dev/null " + list.join(" ");
    const failure = { reason: "ignored-inspection-failed", next: command };
    if (target === undefined) return failure;
    const root = target;
    const next = policy.classifyCommand ?? command;
    let unknown = 0n;
    const limit = policy.unknownBytes;

    async function visit(
      path: string,
      directory: boolean,
    ): Promise<{ reason: string; next: string } | undefined> {
      const full = join(root, path);
      const stat = lstatSync(full);
      if (directory) {
        if (!stat.isDirectory()) return failure;
        const prefix = path + "/";
        if (disposableTree(prefix, policy)) return undefined;
        const handle = opendirSync(full);
        try {
          for (let child = handle.readSync(); child; child = handle.readSync()) {
            const name = child.name;
            // UTF-8 replacement can alias another entry. Never look it up.
            if (name.includes("\uFFFD")) return failure;
            if (name === ".git")
              return {
                ...failure,
                next: "git -C " + shellQuote(full) + " rev-parse --absolute-git-dir",
              };
            const block = await visit(prefix + name, child.isDirectory());
            if (block) return block;
          }
        } finally {
          handle.closeSync();
        }
        return undefined;
      }
      if ((!stat.isFile() && !stat.isSymbolicLink()) || !Number.isSafeInteger(stat.size))
        return failure;
      const match = (pattern: string) => matches(pattern, path);
      if (policy.evidence?.some(match) === true) {
        if (!stat.isFile() || !(await exported(options.proof, root, path, stat.size)))
          return {
            reason: "evidence-export-proof",
            next: policy.exportCommand ?? "swarmready help worktree",
          };
        return undefined;
      }
      const disposable = policy.disposable?.some(match) === true;
      const copied = policy.copiedConfig?.some(match) === true;
      if (disposable && copied) return { reason: "ambiguous-ignored", next };
      if (disposable || copied) return undefined;
      unknown += BigInt(stat.size);
      if (limit === undefined || !Number.isSafeInteger(limit) || unknown > BigInt(limit))
        return { reason: "unknown-ignored-limit", next };
      return undefined;
    }

    try {
      const clock = options.monotonic ?? (() => performance.now());
      const deadline = clock() + inspectionTimeout;
      const raw = git(root, [...list, "-z"]);
      if (clock() >= deadline) return failure;
      const names = decoder.decode(raw).split("\0");
      if (names.pop() !== "") return failure;
      for (const [index, name] of names.entries()) {
        const directory = name.endsWith("/");
        // Git may report a directory together with its individually ignored children.
        if (directory && names[index + 1]?.startsWith(name) === true) continue;
        const path = directory ? name.slice(0, -1) : name;
        const parts = path.split("/");
        if (parts.some((part) => !part || part === "." || part === "..")) return failure;
        let parent = root;
        for (const part of parts.slice(0, -1)) {
          parent = join(parent, part);
          if (!lstatSync(parent).isDirectory()) return failure;
        }
        const block = await visit(path, directory);
        if (block) return block;
      }
    } catch {
      return failure;
    }
    return undefined;
  },
} satisfies Gate;
