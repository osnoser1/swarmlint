import {
  defineRule,
  type Definition,
  type ESTree,
  type Scope,
  type SourceCode,
} from "@oxlint/plugins";

function definitionOf(
  source: SourceCode,
  node: Extract<ESTree.Node, { type: "Identifier" }>,
): Definition | undefined {
  for (let scope: Scope | null = source.getScope(node); scope !== null; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable !== undefined) return variable.defs[0];
  }
  return undefined;
}

function processImport(definition: Definition | undefined): ESTree.Node | undefined {
  const parent = definition?.parent;
  if (definition?.type !== "ImportBinding" || parent?.type !== "ImportDeclaration")
    return undefined;
  const module = parent.source.value;
  return module === "node:process" || module === "process" ? definition.node : undefined;
}

function isProperty(node: ESTree.MemberExpression, name: string): boolean {
  const { property } = node;
  return node.computed
    ? property.type === "Literal" && property.value === name
    : property.type === "Identifier" && property.name === name;
}

function isProcessObject(source: SourceCode, node: ESTree.Expression): boolean {
  if (node.type === "MemberExpression") {
    return (
      isProperty(node, "process") &&
      node.object.type === "Identifier" &&
      node.object.name === "globalThis" &&
      definitionOf(source, node.object) === undefined
    );
  }
  if (node.type !== "Identifier") return false;
  const definition = definitionOf(source, node);
  if (node.name === "process" && definition === undefined) return true;
  const binding = processImport(definition);
  return binding?.type === "ImportDefaultSpecifier" || binding?.type === "ImportNamespaceSpecifier";
}

function isKill(source: SourceCode, callee: ESTree.Node): boolean {
  if (callee.type === "MemberExpression") {
    return isProperty(callee, "kill") && isProcessObject(source, callee.object);
  }
  if (callee.type !== "Identifier") return false;
  const binding = processImport(definitionOf(source, callee));
  if (binding?.type !== "ImportSpecifier") return false;
  return (
    (binding.imported.type === "Identifier" ? binding.imported.name : binding.imported.value) ===
    "kill"
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Route direct process-group signals through the teardown owner." },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        const [pid] = node.arguments;
        if (
          pid?.type !== "UnaryExpression" ||
          pid.operator !== "-" ||
          !isKill(sourceCode, node.callee)
        )
          return;
        context.report({
          node,
          message: `Direct process-group signal via ${sourceCode.getText(node.callee)}(${sourceCode.getText(pid)}). Use the repository's signalGroup function.`,
        });
      },
    };
  },
});
