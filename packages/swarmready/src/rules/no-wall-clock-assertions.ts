import { defineRule, type Context, type ESTree } from "@oxlint/plugins";

import { member, reference, resolve } from "./test-determinism/ast.ts";
import { controlledDate } from "./test-determinism/clock.ts";
import { exemption, runtimeFile, timingOptions } from "./test-determinism/policy.ts";

const elapsedOperators = new Set([
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "===",
  "!=",
  "!==",
  "+",
  "-",
  "*",
  "/",
  "%",
]);
const performancePattern = /\.perf\.(?:test|spec)\.[cm]?[jt]sx?$/u;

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

function elapsed(context: Context, input: ESTree.Node, assertion: ESTree.Node, depth = 0): boolean {
  if (depth >= 20) return false;
  const { sourceCode } = context;
  const node = resolve(sourceCode, input);
  if (node.type === "BinaryExpression" && elapsedOperators.has(node.operator)) {
    if (
      node.operator === "-" &&
      (wallTimestamp(context, resolve(sourceCode, node.left), assertion) ||
        wallTimestamp(context, resolve(sourceCode, node.right), assertion))
    )
      return true;
    return (
      elapsed(context, node.left, assertion, depth + 1) ||
      elapsed(context, node.right, assertion, depth + 1)
    );
  }
  if (node.type === "UnaryExpression" && ["+", "-", "!"].includes(node.operator))
    return elapsed(context, node.argument, assertion, depth + 1);
  if (node.type === "LogicalExpression")
    return (
      elapsed(context, node.left, assertion, depth + 1) ||
      elapsed(context, node.right, assertion, depth + 1)
    );
  return false;
}

function hasMatcher(expectation: ESTree.CallExpression): boolean {
  let expression: ESTree.Node = expectation;
  while (expression.parent.type === "MemberExpression" && expression.parent.object === expression)
    expression = expression.parent;
  return (
    expression !== expectation &&
    expression.parent.type === "CallExpression" &&
    expression.parent.callee === expression
  );
}

export default defineRule({
  meta: { type: "problem", schema: timingOptions() },
  create(context) {
    const performanceLane = runtimeFile(context, performancePattern);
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
            (api.path[0] === "assert" || (api.path[0] === "expect" && hasMatcher(node))));
        if (!assertion || !node.arguments.some((argument) => elapsed(context, argument, node)))
          return;
        if (performanceLane && exemption(context, node)) return;
        context.report({
          node,
          message: `${sourceCode.getText(node.callee)} asserts elapsed wall time. Inject a clock, advance mock timers and assert the state or a deterministic duration.`,
        });
      },
    };
  },
});
