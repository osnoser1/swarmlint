import { defineRule, type ESTree } from "@oxlint/plugins";

const patternMethods = new Set(["match", "matchAll", "search", "split", "replace", "replaceAll"]);
const message =
  "Use the compatibility wrapper for pattern matching, such as pythonRegex from src/parity/regex.ts.";

function propertyName(node: ESTree.Node, computed: boolean): string | undefined {
  if (!computed && node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use a compatibility wrapper for regular expressions and patterns." },
  },
  create(context) {
    const { sourceCode } = context;

    function isGlobal(node: ESTree.Node | null, name: string): boolean {
      if (node?.type !== "Identifier" || node.name !== name) return false;
      return sourceCode
        .getScope(node)
        .references.some(
          (reference) =>
            reference.identifier === node &&
            reference.isRead() &&
            (reference.resolved?.defs.length ?? 0) === 0,
        );
    }

    function checkDestructure(pattern: ESTree.Node, value: ESTree.Node | null): void {
      if (pattern.type !== "ObjectPattern" || !isGlobal(value, "globalThis")) return;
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
          parent === "TSQualifiedName"
        )
          return;
        if (isGlobal(node, "RegExp")) context.report({ node, message });
      },
      MemberExpression(node) {
        if (
          propertyName(node.property, node.computed) === "RegExp" &&
          isGlobal(node.object, "globalThis")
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
        if (
          pattern?.type !== "TemplateLiteral" &&
          !(pattern?.type === "Literal" && typeof pattern.value === "string")
        ) {
          return;
        }
        const { callee } = node;
        if (callee.type !== "MemberExpression") return;
        const method = propertyName(callee.property, callee.computed);
        if (method !== undefined && patternMethods.has(method))
          context.report({ node: pattern, message });
      },
    };
  },
});
