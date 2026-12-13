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

function unwrap(node: ESTree.Node | undefined): ESTree.Node | undefined {
  if (
    node?.type === "TSAsExpression" ||
    node?.type === "TSNonNullExpression" ||
    node?.type === "TSSatisfiesExpression" ||
    node?.type === "TSTypeAssertion" ||
    node?.type === "ParenthesizedExpression"
  ) {
    return unwrap(node.expression);
  }
  return node;
}

function isProcessObject(source: SourceCode, receiver: ESTree.Expression): boolean {
  const node = unwrap(receiver);
  if (node?.type === "MemberExpression") {
    const object = unwrap(node.object);
    return (
      isProperty(node, "process") &&
      object?.type === "Identifier" &&
      object.name === "globalThis" &&
      definitionOf(source, object) === undefined
    );
  }
  if (node?.type !== "Identifier") return false;
  const definition = definitionOf(source, node);
  if (node.name === "process" && definition === undefined) return true;
  const binding = processImport(definition);
  return binding?.type === "ImportDefaultSpecifier" || binding?.type === "ImportNamespaceSpecifier";
}

function isKill(source: SourceCode, expression: ESTree.Node): boolean {
  const callee = unwrap(expression);
  if (callee?.type === "MemberExpression") {
    return isProperty(callee, "kill") && isProcessObject(source, callee.object);
  }
  if (callee?.type !== "Identifier") return false;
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
    return {
      CallExpression(node) {
        const [pid] = node.arguments;
        if (pid === undefined) return;
        const target = unwrap(pid);
        if (
          target?.type !== "UnaryExpression" ||
          target.operator !== "-" ||
          !isKill(sourceCode, node.callee)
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
