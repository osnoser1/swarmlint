import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins";

import { unwrap } from "./process/kill.ts";
import { member, reference, value } from "./test-determinism/ast.ts";

function kill(source: SourceCode, callee: ESTree.Node): boolean {
  const api = reference(source, callee);
  const name = api?.path.join(".");
  return (
    (api?.module === "" && (name === "process.kill" || name === "globalThis.process.kill")) ||
    (api?.module === "process" && name === "kill")
  );
}

function arithmeticNegation(source: SourceCode, input: ESTree.Node): ESTree.Node | undefined {
  const node = unwrap(input);
  if (node?.type === "UnaryExpression" && node.operator === "-") return node.argument;
  if (node?.type !== "BinaryExpression") return;
  if (node.operator === "-" && value(source, node.left) === 0) return node.right;
  if (node.operator !== "*") return;
  if (value(source, node.left) === -1) return node.right;
  if (value(source, node.right) === -1) return node.left;
  return undefined;
}

function negatedPid(source: SourceCode, input: ESTree.Node, depth = 0): boolean {
  const node = unwrap(input);
  if (node === undefined || depth >= 20) return false;
  if (node.type === "UnaryExpression" && node.operator === "+")
    return negatedPid(source, node.argument, depth + 1);
  const positivePid = arithmeticNegation(source, node);
  if (positivePid === undefined) return false;
  const operand = value(source, positivePid);
  if (typeof operand === "number") return operand >= 0;
  return arithmeticNegation(source, positivePid) === undefined;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Route direct process-group signals through the teardown owner." },
    schema: [
      {
        type: "object",
        properties: { ownerFunction: { type: "string", pattern: "\\S" } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option = context.options[0] as { ownerFunction?: string } | undefined;
    const configuredOwner = option?.ownerFunction?.trim() ?? "";
    const owner =
      configuredOwner === "" ? "the process-group owner's signaling function" : configuredOwner;
    const { sourceCode } = context;
    // An escaped identifier or string key can spell kill without its raw name.
    if (!sourceCode.text.includes("kill") && !/\\(?:[kilux]|\r|\n)/u.test(sourceCode.text))
      return {};
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (callee === undefined) return;
        const viaCall = callee.type === "MemberExpression" && member(callee) === "call";
        const target = viaCall ? unwrap(callee.object) : callee;
        if (target?.type === "MemberExpression" && member(target) !== "kill") return;
        const pid = node.arguments[viaCall ? 1 : 0];
        if (
          target === undefined ||
          pid === undefined ||
          !negatedPid(sourceCode, pid) ||
          !kill(sourceCode, target)
        )
          return;
        context.report({
          node,
          message: `Direct process-group signal via ${sourceCode.getText(node.callee)}(${sourceCode.getText(pid)}). Use ${owner}.`,
        });
      },
    };
  },
});
