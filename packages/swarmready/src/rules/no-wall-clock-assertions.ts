import { defineRule, type Context, type ESTree } from "@oxlint/plugins";

import { member, property, reference, resolve, value, variable } from "./test-determinism/ast.ts";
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
const comparisons = new Set(["<", ">", "<=", ">=", "==", "===", "!=", "!=="]);
const numericMath = new Set(["abs", "ceil", "floor", "max", "min", "round", "trunc"]);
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
    [
      "performance.now",
      "globalThis.performance.now",
      "process.hrtime",
      "process.hrtime.bigint",
    ].includes(name ?? "")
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

function relativeDeadline(context: Context, input: ESTree.Node): boolean {
  const { sourceCode } = context;
  const node = resolve(sourceCode, input);
  if (node.type !== "BinaryExpression" || node.operator !== "+") return false;
  const left = value(sourceCode, node.left);
  const right = value(sourceCode, node.right);
  return (
    (left === undefined && typeof right === "number" && Number.isFinite(right)) ||
    (right === undefined && typeof left === "number" && Number.isFinite(left))
  );
}

function objectValue(context: Context, access: ESTree.MemberExpression): ESTree.Node | undefined {
  const { sourceCode } = context;
  const name = member(access);
  const { object } = access;
  if (name === undefined || object.type !== "Identifier") return;
  const binding = variable(sourceCode, object);
  const declaration = binding?.defs[0]?.node;
  if (binding === undefined || declaration?.type !== "VariableDeclarator") return;
  if (declaration.parent.type !== "VariableDeclaration" || declaration.parent.kind !== "const")
    return;
  // Only follow a local record used for property reads. An escape or write can replace a value.
  if (!binding.references.every(({ identifier, init }) => init || propertyRead(identifier))) return;
  const field = property(declaration.init ?? undefined, name);
  return field?.kind === "init" ? field.value : undefined;
}

function propertyRead(identifier: ESTree.Node): boolean {
  const access = identifier.parent;
  if (access?.type !== "MemberExpression" || access.object !== identifier) return false;
  const use = access.parent;
  return (
    !(use.type === "AssignmentExpression" && use.left === access) &&
    !(use.type === "CallExpression" && use.callee === access) &&
    use.type !== "UpdateExpression" &&
    use.type !== "TaggedTemplateExpression" &&
    !(use.type === "UnaryExpression" && use.operator === "delete") &&
    ![
      "ArrayPattern",
      "ObjectPattern",
      "Property",
      "AssignmentPattern",
      "RestElement",
      "ForInStatement",
      "ForOfStatement",
    ].includes(use.type)
  );
}

function timestampOperation(
  context: Context,
  node: Extract<ESTree.Node, { type: "BinaryExpression" }>,
  assertion: ESTree.Node,
): boolean {
  const { sourceCode } = context;
  if (
    node.operator === "-" &&
    (wallTimestamp(context, resolve(sourceCode, node.left), assertion) ||
      wallTimestamp(context, resolve(sourceCode, node.right), assertion))
  )
    return true;
  if (
    comparisons.has(node.operator) &&
    ((relativeDeadline(context, node.right) &&
      wallTimestamp(context, resolve(sourceCode, node.left), assertion)) ||
      (relativeDeadline(context, node.left) &&
        wallTimestamp(context, resolve(sourceCode, node.right), assertion)))
  )
    return true;
  return false;
}

function elapsed(context: Context, input: ESTree.Node, assertion: ESTree.Node, depth = 0): boolean {
  if (depth >= 20) return false;
  const { sourceCode } = context;
  const node = resolve(sourceCode, input);
  if (node.type === "BinaryExpression" && elapsedOperators.has(node.operator)) {
    if (timestampOperation(context, node, assertion)) return true;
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
  if (node.type === "MemberExpression") {
    const field = objectValue(context, node);
    return field !== undefined && elapsed(context, field, assertion, depth + 1);
  }
  if (node.type === "CallExpression") {
    const api = reference(sourceCode, node.callee);
    return (
      api?.module === "" &&
      api.path.length === 2 &&
      api.path[0] === "Math" &&
      numericMath.has(api.path[1] ?? "") &&
      node.arguments.some((argument) => elapsed(context, argument, assertion, depth + 1))
    );
  }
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
