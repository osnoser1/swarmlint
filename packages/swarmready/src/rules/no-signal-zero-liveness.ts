import { defineRule } from "@oxlint/plugins";

import { isKill } from "./process/kill.ts";
import { reference, value } from "./test-determinism/ast.ts";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Check process liveness without treating zombies as live owners." },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        const signal = node.arguments[1];
        if (signal === undefined || value(sourceCode, signal) !== 0) return;
        if (!isKill(sourceCode, node.callee)) {
          const api = reference(sourceCode, node.callee);
          if (api?.module !== "process" || api.path.join(".") !== "kill") return;
        }
        context.report({
          node,
          message:
            "Signal zero also succeeds for zombies. Await the child's exit or use process inspection that rejects zombies, such as checking for state Z in /proc/<pid>/stat on Linux.",
        });
      },
    };
  },
});
