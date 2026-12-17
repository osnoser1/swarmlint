import { shellQuote } from "../shared/output.ts";
import type { Context, Gate } from "./gate.ts";

type Tree = Context & { target: string; admin: string; command: string };
export function treeGate(
  order: number,
  reasons: string[],
  check: (tree: Tree) => ReturnType<Gate["check"]>,
): Gate {
  return {
    order,
    reasons,
    check(context) {
      const { target, git, retry } = context;
      const incomplete = { reason: "inspection-incomplete", next: retry };
      if (target === undefined) return incomplete;
      try {
        context.admin ??= git(target, ["rev-parse", "--absolute-git-dir"])
          .toString()
          .replace(/\n$/u, "");
        if (!context.admin) return incomplete;
        return check({
          ...context,
          target,
          admin: context.admin,
          command: "git -C " + shellQuote(target),
        });
      } catch {
        return incomplete;
      }
    },
  };
}
