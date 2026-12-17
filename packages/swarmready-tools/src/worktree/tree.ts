import { shellQuote } from "../shared/output.ts";
import type { Context, Gate } from "./gate.ts";
import { InvalidFilter, readTreeConfig, type TreeConfig } from "./tree-config.ts";

type Tree = Context & { treeConfig: TreeConfig; target: string; admin: string; command: string };
export function treeGate(
  order: number,
  reasons: string[],
  check: (tree: Tree) => ReturnType<Gate["check"]>,
): Gate {
  return {
    order,
    reasons,
    check(context) {
      const { target, git, retry, admin } = context;
      const incomplete = { reason: "inspection-incomplete", next: retry };
      if (target === undefined || admin === undefined) return incomplete;
      try {
        context.treeConfig ??= readTreeConfig(git, target);
        const treeConfig = context.treeConfig;
        return check({
          ...context,
          target,
          admin,
          treeConfig,
          git: (cwd, args) => git(cwd, [...treeConfig.overrides, ...args]),
          command: ["git", "-C", shellQuote(target), ...treeConfig.overrides.map(shellQuote)].join(
            " ",
          ),
        });
      } catch (error) {
        if (
          error instanceof InvalidFilter ||
          (reasons.includes("tracked-edits") && context.treeConfig?.missingRequiredFilter === true)
        )
          return {
            ...incomplete,
            next: "git -C " + shellQuote(target) + " config --get-regexp '^filter\\.'",
          };
        return incomplete;
      }
    },
  };
}
