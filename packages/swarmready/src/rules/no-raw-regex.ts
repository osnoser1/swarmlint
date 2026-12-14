import { defineRule, type ESTree } from "@oxlint/plugins";

import { unwrap } from "./process/kill.ts";

const patternMethods = new Set(["match", "matchAll", "search"]);
const globalObjects = new Set(["globalThis", "global", "window", "self"]);

function propertyName(node: ESTree.Node, computed: boolean): string | undefined {
  if (!computed && node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
}

function isInstanceCheck(node: ESTree.Node): boolean {
  const parent = node.parent;
  if (parent?.type === "BinaryExpression")
    return parent.operator === "instanceof" && parent.right === node;
  return (
    (parent?.type === "TSAsExpression" ||
      parent?.type === "TSNonNullExpression" ||
      parent?.type === "TSSatisfiesExpression" ||
      parent?.type === "TSTypeAssertion" ||
      parent?.type === "ParenthesizedExpression") &&
    parent.expression === node &&
    isInstanceCheck(parent)
  );
}

function patternText(input: ESTree.Node | undefined, computed: boolean): boolean {
  const node = unwrap(input);
  if (node?.type === "TemplateLiteral") return true;
  if (node?.type === "Literal") return typeof node.value === "string";
  return (
    computed &&
    node?.type === "BinaryExpression" &&
    node.operator === "+" &&
    (patternText(node.left, true) || patternText(node.right, true))
  );
}

function patternMessage(method: string | undefined, wrapperMessage: string): string | undefined {
  if (method === undefined) return undefined;
  if (patternMethods.has(method)) return wrapperMessage;
  if (method === "split")
    return "Use a named string constant for the literal separator passed to split.";
  if (method === "replace" || method === "replaceAll") {
    return `Use a named string constant for the literal search text passed to ${method}.`;
  }
  return undefined;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use a compatibility wrapper for regular expressions and patterns." },
    schema: [
      {
        type: "object",
        properties: { alternative: { type: "string", pattern: "\\S" } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option = context.options[0] as { alternative?: string } | undefined;
    const alternative = option?.alternative?.trim() ?? "";
    const wrapper = alternative === "" ? "the project's compatibility wrapper" : alternative;
    const message = `Use ${wrapper} for pattern matching.`;
    const { sourceCode } = context;

    function isGlobal(node: ESTree.Node): boolean {
      return sourceCode
        .getScope(node)
        .references.some(
          (reference) =>
            reference.identifier === node &&
            reference.isRead() &&
            (reference.resolved?.defs.length ?? 0) === 0,
        );
    }

    function isGlobalObject(node: ESTree.Node | null): boolean {
      const receiver = unwrap(node ?? undefined);
      return (
        receiver?.type === "Identifier" && globalObjects.has(receiver.name) && isGlobal(receiver)
      );
    }

    function checkDestructure(pattern: ESTree.Node, value: ESTree.Node | null): void {
      if (pattern.type !== "ObjectPattern" || !isGlobalObject(value)) return;
      for (const property of pattern.properties) {
        if (
          property.type === "Property" &&
          propertyName(property.key, property.computed) === "RegExp"
        ) {
          context.report({ node: property.key, message });
        }
      }
    }

    return {
      Literal(node) {
        if ("regex" in node) context.report({ node, message });
      },
      "Identifier[name='RegExp']"(node: ESTree.Node) {
        // Report the global reference itself so aliases are caught where they acquire it.
        const parent = node.parent?.type;
        if (
          parent === "TSTypeReference" ||
          parent === "TSTypeQuery" ||
          parent === "TSQualifiedName" ||
          isInstanceCheck(node)
        )
          return;
        if (isGlobal(node)) context.report({ node, message });
      },
      MemberExpression(node) {
        if (
          propertyName(node.property, node.computed) === "RegExp" &&
          !isInstanceCheck(node) &&
          isGlobalObject(node.object)
        ) {
          context.report({ node, message });
        }
      },
      VariableDeclarator(node) {
        checkDestructure(node.id, node.init);
      },
      AssignmentExpression(node) {
        checkDestructure(node.left, node.right);
      },
      CallExpression(node) {
        const [pattern] = node.arguments;
        const { callee } = node;
        if (pattern === undefined || callee.type !== "MemberExpression") return;
        const method = propertyName(callee.property, callee.computed);
        const diagnostic = patternMessage(method, message);
        if (diagnostic !== undefined && patternText(pattern, patternMethods.has(method ?? "")))
          context.report({ node: pattern, message: diagnostic });
      },
    };
  },
});
