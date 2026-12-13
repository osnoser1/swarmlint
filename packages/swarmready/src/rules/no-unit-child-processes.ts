import { defineRule } from "@oxlint/plugins";

import { reference } from "./test-determinism/ast.ts";
import { runtimeFile, timingOptions } from "./test-determinism/policy.ts";

const processCalls = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);

export default defineRule({
  meta: { type: "problem", schema: timingOptions() },
  create(context) {
    if (runtimeFile(context)) return {};
    return {
      CallExpression(node) {
        const api = reference(context.sourceCode, node.callee);
        const name = api?.path.at(-1);
        const builtin =
          api?.module === "child_process" && name !== undefined && processCalls.has(name);
        const bun =
          api?.module === "" &&
          (api.path.join(".") === "Bun.spawn" || api.path.join(".") === "Bun.spawnSync");
        if (!builtin && !bun) return;
        context.report({
          node,
          message: `${name ?? "spawn"} starts a child process. Inject a process adapter and assert against a fake, or move the contract to a dedicated *.process.test.ts test.`,
        });
      },
    };
  },
});
