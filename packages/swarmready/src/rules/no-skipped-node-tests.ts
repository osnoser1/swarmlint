import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins";

import { nodeTest, property, reference, resolve, value } from "./test-determinism/ast.ts";
import { documented } from "./test-determinism/policy.ts";

const quarantine = /^quarantine: #[1-9]\d* \S/u;
const capability = /^capability: \S/u;

function capabilityCheck(sourceCode: SourceCode, node: ESTree.Node, depth = 0): boolean {
  if (depth >= 20) return false;
  const comparison = resolve(sourceCode, node);
  if (comparison.type === "LogicalExpression") {
    if (comparison.operator === "&&")
      return (
        capabilityCheck(sourceCode, comparison.left, depth + 1) ||
        capabilityCheck(sourceCode, comparison.right, depth + 1)
      );
    if (comparison.operator === "||")
      return (
        capabilityCheck(sourceCode, comparison.left, depth + 1) &&
        capabilityCheck(sourceCode, comparison.right, depth + 1)
      );
  }
  if (
    comparison.type !== "BinaryExpression" ||
    (comparison.operator !== "===" && comparison.operator !== "!==")
  )
    return false;
  return (
    capabilityComparison(sourceCode, comparison.left, comparison.right) ||
    capabilityComparison(sourceCode, comparison.right, comparison.left)
  );
}

function environmentKey(sourceCode: SourceCode, node: ESTree.Node): boolean {
  const api = reference(sourceCode, node);
  if (api?.module === "process") return api.path[0] === "env" && api.path.length === 2;
  return (
    api?.module === "" &&
    api.path.length === 3 &&
    api.path[0] === "process" &&
    api.path[1] === "env"
  );
}

function capabilityComparison(
  sourceCode: SourceCode,
  input: ESTree.Node,
  expected: ESTree.Node,
): boolean {
  const subject = resolve(sourceCode, input);
  const setting = value(sourceCode, expected);
  if (subject.type === "CallExpression" && typeof setting === "number") {
    const api = reference(sourceCode, subject.callee);
    return api?.module === "" && api.path.join(".") === "process.getuid";
  }
  if (typeof setting !== "string") return false;
  const api = reference(sourceCode, subject);
  const path = api?.path.join(".");
  return (
    (api?.module === "" && (path === "process.platform" || path === "process.arch")) ||
    (api?.module === "process" && (path === "platform" || path === "arch")) ||
    environmentKey(sourceCode, subject)
  );
}

export default defineRule({
  meta: { type: "problem" },
  create(context) {
    const { sourceCode } = context;

    function documentedEnvironment(contextNode: ESTree.Node, input: ESTree.Node): boolean {
      const predicate = resolve(sourceCode, input);
      return (
        predicate.type === "UnaryExpression" &&
        predicate.operator === "!" &&
        environmentKey(sourceCode, predicate.argument) &&
        documented(context, contextNode, capability)
      );
    }

    function skipGuarded(node: ESTree.CallExpression): boolean {
      let child: ESTree.Node = node;
      for (
        let ancestor: ESTree.Node | null = node.parent;
        ancestor !== null;
        ancestor = ancestor.parent
      ) {
        if (ancestor.type === "IfStatement" && child !== ancestor.test)
          return (
            capabilityCheck(sourceCode, ancestor.test) || documented(context, ancestor, capability)
          );
        if (
          ["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(
            ancestor.type,
          )
        )
          return false;
        child = ancestor;
      }
      return false;
    }

    return {
      CallExpression(node) {
        const api = reference(sourceCode, node.callee);
        const skipMethod =
          (nodeTest(api) || (api?.module === "test-context" && api.path.length === 1)) &&
          api.path.at(-1) === "skip";
        if (!skipMethod && !nodeTest(api)) return;
        const skipOption = node.arguments
          .map((arg) => property(resolve(sourceCode, arg), "skip"))
          .find((option) => option !== undefined);
        if (
          !skipMethod &&
          (skipOption === undefined || value(sourceCode, skipOption.value) === false)
        )
          return;
        if (documented(context, node, quarantine)) return;
        if (
          skipMethod
            ? skipGuarded(node)
            : skipOption !== undefined &&
              (capabilityCheck(sourceCode, skipOption.value) ||
                documentedEnvironment(node, skipOption.value))
        )
          return;
        const registration = api.module === "test-context" && skipMethod ? api.testCall : node;
        const title = registration?.arguments[0];
        const name = value(sourceCode, title);
        const testName = typeof name === "string" ? ` ${JSON.stringify(name)}` : "";
        context.report({
          node,
          message: `Skipped test${testName} needs a tracked reason. Restore the test or add // quarantine: #1234 <reason>.`,
        });
      },
    };
  },
});
