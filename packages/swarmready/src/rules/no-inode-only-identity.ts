import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins";

import { member, reference, resolve } from "./test-determinism/ast.ts";

type Comparison = { left: ESTree.Node; right: ESTree.Node; join: "&&" | "||" };
const inodeFields = new Set(["ino", "inode"]);
const deviceFields = new Set(["dev", "device"]);

function comparison(source: SourceCode, node: ESTree.Node): Comparison | undefined {
  if (node.type === "BinaryExpression") {
    const { left, right, operator } = node;
    if (operator === "===" || operator === "==") return { left, right, join: "&&" };
    if (operator === "!==" || operator === "!=") return { left, right, join: "||" };
  }
  if (node.type === "CallExpression" && member(node.callee) === "is") {
    const api = reference(source, node.callee);
    const [left, right] = node.arguments;
    if (
      api?.module === "" &&
      api.path.join(".") === "Object.is" &&
      left !== undefined &&
      right !== undefined
    ) {
      return { left, right, join: "&&" };
    }
  }
  return undefined;
}

function receiver(
  source: SourceCode,
  node: ESTree.Node,
  fields: ReadonlySet<string>,
): string | undefined {
  const operand = resolve(source, node);
  if (operand.type !== "MemberExpression" || !fields.has(member(operand) ?? "")) return;
  return source.getText(operand.object);
}

function hasDeviceComparison(
  source: SourceCode,
  node: ESTree.Node,
  receivers: readonly [string, string],
  join: Comparison["join"],
): boolean {
  if (node.type === "LogicalExpression" && node.operator === join) {
    return (
      hasDeviceComparison(source, node.left, receivers, join) ||
      hasDeviceComparison(source, node.right, receivers, join)
    );
  }
  return isDeviceComparison(source, node, receivers, join);
}

function isDeviceComparison(
  source: SourceCode,
  node: ESTree.Node,
  receivers: readonly [string, string],
  join: Comparison["join"],
): boolean {
  if (node.type === "UnaryExpression" && node.operator === "!") {
    return isDeviceComparison(source, node.argument, receivers, join === "&&" ? "||" : "&&");
  }
  const pair = comparison(source, node);
  if (pair?.join !== join) return false;
  const a = receiver(source, pair.left, deviceFields);
  const b = receiver(source, pair.right, deviceFields);
  const [left, right] = receivers;
  return (a === left && b === right) || (a === right && b === left);
}

function exits(statement: ESTree.Node): boolean {
  const node =
    statement.type === "BlockStatement" && statement.body.length === 1
      ? statement.body[0]
      : statement;
  return (
    node?.type === "ReturnStatement" ||
    node?.type === "ThrowStatement" ||
    node?.type === "BreakStatement" ||
    node?.type === "ContinueStatement"
  );
}

function hasEqualityGuard(
  source: SourceCode,
  expression: ESTree.Node,
  receivers: readonly [string, string],
  comparisonJoin: Comparison["join"],
): boolean {
  const parent = expression.parent;
  if (parent?.type === "ConditionalExpression") {
    const fallback = parent.consequent === expression ? parent.alternate : parent.consequent;
    const join = parent.consequent === expression ? "&&" : "||";
    return (
      parent.test !== expression &&
      fallback.type === "Literal" &&
      fallback.value === (comparisonJoin === "||") &&
      isDeviceComparison(source, parent.test, receivers, join)
    );
  }
  if (parent?.type !== "ReturnStatement" || parent.parent.type !== "BlockStatement") return false;
  const { body } = parent.parent;
  const guard = body[body.indexOf(parent) - 1];
  return (
    guard?.type === "IfStatement" &&
    guard.alternate === null &&
    exits(guard.consequent) &&
    hasDeviceComparison(source, guard.test, receivers, "||")
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Include the device when comparing inode identity." },
  },
  create(context) {
    const { sourceCode } = context;
    function check(node: ESTree.Node): void {
      const pair = comparison(sourceCode, node);
      if (pair === undefined) return;
      const left = receiver(sourceCode, pair.left, inodeFields);
      const right = receiver(sourceCode, pair.right, inodeFields);
      if (left === undefined || right === undefined) return;
      let part = node;
      while (part.parent?.type === "LogicalExpression" && part.parent.operator === pair.join) {
        const sibling = part.parent.left === part ? part.parent.right : part.parent.left;
        if (hasDeviceComparison(sourceCode, sibling, [left, right], pair.join)) return;
        part = part.parent;
      }
      if (hasEqualityGuard(sourceCode, part, [left, right], pair.join)) return;
      context.report({
        node,
        message:
          "Inodes are only unique within a device. Compare the device and inode of both files, and include birth time when guarding against replacement.",
      });
    }

    return { BinaryExpression: check, CallExpression: check };
  },
});
