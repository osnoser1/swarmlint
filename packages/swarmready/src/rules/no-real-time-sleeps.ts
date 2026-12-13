import { defineRule } from "@oxlint/plugins";

import { controlled } from "./test-determinism/clock.ts";
import { runtimeFile } from "./test-determinism/policy.ts";
import { timer } from "./test-determinism/timers.ts";

export default defineRule({
  meta: { type: "problem" },
  create(context) {
    if (runtimeFile.test(context.filename)) return {};
    return {
      CallExpression(node) {
        const wait = timer(context, node);
        if (wait === undefined || controlled(context, node, wait.name)) return;
        context.report({
          node,
          message: `${wait.name} uses a real timer. Advance the runner's fake timers or await a readiness promise that the tested code resolves.`,
        });
      },
    };
  },
});
