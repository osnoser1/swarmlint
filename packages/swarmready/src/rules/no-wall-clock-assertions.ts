import { defineRule, type Context, type ESTree } from "@oxlint/plugins";

import { contains, member, reference, resolve } from "./test-determinism/ast.ts";
import { controlledDate } from "./test-determinism/clock.ts";
import { exemption } from "./test-determinism/policy.ts";

const comparison = new Set(["<", ">", "<=", ">=", "==", "===", "!=", "!==", "-"]);

function liveDate(context: Context, node: ESTree.NewExpression, assertion: ESTree.Node): boolean {
  const { sourceCode } = context;
  const api = reference(sourceCode, node.callee);
  return (
    api?.module === "" &&
    api.path.join(".") === "Date" &&
    node.arguments.length === 0 &&
    !controlledDate(context, node, assertion)
  );
}

function wallTimestamp(context: Context, node: ESTree.Node, assertion: ESTree.Node): boolean {
  const { sourceCode } = context;
  if (node.type === "NewExpression") return liveDate(context, node, assertion);
  if (node.type !== "CallExpression") return false;
  const api = reference(sourceCode, node.callee);
  const name = api?.path.join(".");
  if (api?.module === "" && name === "Date.now") return !controlledDate(context, node, assertion);
  if (
    api?.module === "" &&
    ["performance.now", "process.hrtime", "process.hrtime.bigint"].includes(name ?? "")
  )
    return true;
  if (api?.module === "perf_hooks" && name === "performance.now") return true;
  if (
    node.callee.type === "MemberExpression" &&
    ["getTime", "valueOf"].includes(member(node.callee) ?? "")
  ) {
    const receiver = resolve(sourceCode, node.callee.object);
    return receiver.type === "NewExpression" && wallTimestamp(context, receiver, assertion);
  }
  return false;
}

function derived(context: Context, input: ESTree.Node, assertion: ESTree.Node, depth = 0): boolean {
  if (depth >= 20) return false;
  const node = resolve(context.sourceCode, input);
  if (wallTimestamp(context, node, assertion)) return true;
  if (node.type === "BinaryExpression" && comparison.has(node.operator))
    return (
      derived(context, node.left, assertion, depth + 1) ||
      derived(context, node.right, assertion, depth + 1)
    );
  if (node.type === "UnaryExpression" && (node.operator === "+" || node.operator === "!"))
    return derived(context, node.argument, assertion, depth + 1);
  if (node.type === "LogicalExpression")
    return (
      derived(context, node.left, assertion, depth + 1) ||
      derived(context, node.right, assertion, depth + 1)
    );
  return false;
}

export default defineRule({
  meta: { type: "problem" },
  create(context) {
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        const api = reference(sourceCode, node.callee);
        if (api === undefined) return;
        const assertion =
          api.module === "assert" ||
          api.module === "assert/strict" ||
          (api.module === "test-context" && api.path[0] === "assert") ||
          ((api.module === "" || api.module === "vitest" || api.module === "@jest/globals") &&
            ["assert", "expect"].includes(api.path[0] ?? ""));
        if (
          !assertion ||
          !node.arguments.some((argument) =>
            contains(sourceCode, argument, (part) => derived(context, part, node)),
          )
        )
          return;
        if (
          /\.perf\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(context.filename) &&
          exemption(context, node)
        )
          return;
        context.report({
          node,
          message: `${sourceCode.getText(node.callee)} asserts elapsed wall time. Inject a clock, advance mock timers and assert the state or a deterministic duration.`,
        });
      },
    };
  },
});
