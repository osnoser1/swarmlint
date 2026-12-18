import { shellQuote } from "../shared/output.ts";
import type { Context, Gate, Pass } from "./gate.ts";
import { InvalidFilter, readTreeConfig, type TreeConfig } from "./tree-config.ts";

type Tree = Context & { treeConfig: TreeConfig; target: string; admin: string; command: string };
export function treeGate(
  order: number,
  reasons: string[],
  check: (tree: Tree, pass: Pass) => ReturnType<Gate["check"]>,
): Gate {
  return {
    order,
    reasons,
    async check(context, pass) {
      const { target, git, retry, admin } = context;
      const incomplete = { reason: "inspection-incomplete", next: retry };
      if (target === undefined || admin === undefined) return incomplete;
      try {
        context.treeConfig ??= await readTreeConfig(git, target);
        const treeConfig = context.treeConfig;
        return await check(
          {
            ...context,
            target,
            admin,
            treeConfig,
            git: (cwd, args) => git(cwd, [...treeConfig.overrides, ...args]),
            command: [
              "git",
              "-C",
              shellQuote(target),
              ...treeConfig.overrides.map(shellQuote),
            ].join(" "),
          },
          pass,
        );
      } catch (error) {
        if (error instanceof InvalidFilter)
          return {
            reason: "inspection-incomplete",
            next: "LC_ALL=C git -C " + shellQuote(target) + " config --get-regexp '^filter\\.'",
          };
        return incomplete;
      }
    },
  };
}
