import { defineRule } from "@oxlint/plugins";

import { nodeTest, property, reference, resolve, value } from "./test-determinism/ast.ts";
import {
  exemption,
  positiveMilliseconds,
  runtimeFile,
  threshold,
  timingOptions,
} from "./test-determinism/policy.ts";

export default defineRule({
  meta: {
    type: "problem",
    schema: timingOptions({ minTimeoutMs: positiveMilliseconds }),
  },
  create(context) {
    const runtimeLane = runtimeFile(context);
    const minimum = threshold(context, "minTimeoutMs", 5000);
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        if (!nodeTest(reference(sourceCode, node.callee))) return;
        for (const argument of node.arguments) {
          const timeout = property(resolve(sourceCode, argument), "timeout");
          const duration = value(sourceCode, timeout?.value);
          if (
            typeof duration !== "number" ||
            !Number.isFinite(duration) ||
            duration <= 0 ||
            duration >= minimum
          )
            continue;
          if (runtimeLane && exemption(context, node)) continue;
          context.report({
            node: argument,
            message: `Test timeout is ${duration} ms. Set the runtime timeout to at least ${minimum} ms or use a fake clock when testing expiration.`,
          });
        }
      },
    };
  },
});
