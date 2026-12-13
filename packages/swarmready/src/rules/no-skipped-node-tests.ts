import { defineRule, type ESTree } from "@oxlint/plugins";

import { contains, nodeTest, property, reference, resolve, value } from "./test-determinism/ast.ts";
import { documented } from "./test-determinism/policy.ts";

const quarantine = /^quarantine: #[1-9]\d* \S/u;
const capability = /^capability: \S/u;

export default defineRule({
  meta: { type: "problem" },
  create(context) {
    const { sourceCode } = context;

    function capabilityCheck(node: ESTree.Node): boolean {
      return contains(sourceCode, resolve(sourceCode, node), (part) => {
        const api = part.type === "MemberExpression" ? reference(sourceCode, part) : undefined;
        return (
          api?.module === "" && /^process\.(?:platform|arch|env)(?:\.|$)/u.test(api.path.join("."))
        );
      });
    }

    function skipGuarded(node: ESTree.CallExpression): boolean {
      let child: ESTree.Node = node;
      for (
        let ancestor: ESTree.Node | null = node.parent;
        ancestor !== null;
        ancestor = ancestor.parent
      ) {
        if (ancestor.type === "IfStatement" && child !== ancestor.test)
          return capabilityCheck(ancestor.test) || documented(context, ancestor, capability);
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
            : skipOption !== undefined && capabilityCheck(skipOption.value)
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
