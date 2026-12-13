import { defineRule, type ESTree, type Scope, type SourceCode } from "@oxlint/plugins";

const fsModules = new Set(["fs", "node:fs"]);
const promiseModules = new Set(["fs/promises", "node:fs/promises"]);

function memberName(member: ESTree.MemberExpression): string | undefined {
  const { property } = member;
  if (!member.computed && property.type === "Identifier") return property.name;
  if (property.type === "Literal" && typeof property.value === "string") return property.value;
  return undefined;
}

function importName(specifier: ESTree.ImportSpecifier): string {
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
}

function operationFromImport(
  specifier: ESTree.Node,
  module: string,
  member: ESTree.MemberExpression | undefined,
  promisesProperty: boolean,
): { module: string; name: string } | undefined {
  if (specifier.type === "ImportSpecifier") {
    const name = importName(specifier);
    if (member === undefined) return { module, name };
    if (!fsModules.has(module) || name !== "promises" || promisesProperty) return undefined;
    const method = memberName(member);
    return method === undefined ? undefined : { module: "node:fs/promises", name: method };
  }
  if (
    member === undefined ||
    (specifier.type !== "ImportDefaultSpecifier" && specifier.type !== "ImportNamespaceSpecifier")
  )
    return undefined;
  if (promisesProperty && !fsModules.has(module)) return undefined;
  const name = memberName(member);
  if (name === undefined) return undefined;
  return { module: promisesProperty ? "node:fs/promises" : module, name };
}

function importedOperation(
  source: SourceCode,
  callee: ESTree.Node,
): { module: string; name: string } | undefined {
  const member = callee.type === "MemberExpression" ? callee : undefined;
  const receiver = member?.object;
  const promises =
    receiver?.type === "MemberExpression" && memberName(receiver) === "promises"
      ? receiver
      : undefined;
  const binding = promises?.object ?? receiver ?? callee;
  if (binding.type !== "Identifier") return undefined;
  for (let scope: Scope | null = source.getScope(binding); scope !== null; scope = scope.upper) {
    const variable = scope.set.get(binding.name);
    if (variable === undefined) continue;
    const [definition] = variable.defs;
    if (definition?.type !== "ImportBinding" || definition.parent?.type !== "ImportDeclaration")
      return undefined;
    return operationFromImport(
      definition.node,
      definition.parent.source.value,
      member,
      promises !== undefined,
    );
  }
  return undefined;
}

function directCall(node: ESTree.Node | null): ESTree.CallExpression | undefined {
  const value = node?.type === "AssignmentExpression" && node.operator === "=" ? node.right : node;
  const expression = value?.type === "AwaitExpression" ? value.argument : value;
  return expression?.type === "CallExpression" ? expression : undefined;
}

function statementCalls(statement: ESTree.Node): Array<ESTree.CallExpression | undefined> {
  if (statement.type === "VariableDeclaration")
    return statement.declarations.map(({ init }) => directCall(init));
  if (statement.type === "ExpressionStatement") return [directCall(statement.expression)];
  if (statement.type === "ReturnStatement") return [directCall(statement.argument)];
  return [undefined];
}

function pathKey(node: ESTree.Node): string | undefined {
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "Literal" && typeof node.value === "string") return JSON.stringify(node.value);
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    const cooked = node.quasis[0]?.value.cooked;
    return typeof cooked === "string" ? JSON.stringify(cooked) : undefined;
  }
  if (node.type !== "MemberExpression") return undefined;
  const object = pathKey(node.object);
  const property =
    !node.computed && node.property.type === "Identifier"
      ? JSON.stringify(node.property.name)
      : pathKey(node.property);
  if (object === undefined || property === undefined) return undefined;
  return `${object}[${property}]`;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Capture an exclusive lock's identity from its descriptor." },
    schema: [
      {
        type: "object",
        properties: {
          identityModules: { type: "array", items: { type: "string" }, uniqueItems: true },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option = context.options.at(0) as { identityModules?: string[] } | undefined;
    const identityModules = new Set(option?.identityModules);
    const { sourceCode } = context;

    function openedPath(call: ESTree.CallExpression): string | undefined {
      const [path, flags] = call.arguments;
      if (path === undefined || flags?.type !== "Literal" || flags.value !== "wx") return undefined;
      const operation = importedOperation(sourceCode, call.callee);
      if (
        operation !== undefined &&
        ((fsModules.has(operation.module) && operation.name === "openSync") ||
          (promiseModules.has(operation.module) && operation.name === "open"))
      ) {
        return pathKey(path);
      }
      return undefined;
    }

    function checkIdentity(call: ESTree.CallExpression, path: string): void {
      const [argument] = call.arguments;
      if (argument === undefined || pathKey(argument) !== path) return;
      const operation = importedOperation(sourceCode, call.callee);
      if (operation === undefined) return;
      if (
        (fsModules.has(operation.module) &&
          (operation.name === "statSync" || operation.name === "lstatSync")) ||
        (promiseModules.has(operation.module) &&
          (operation.name === "stat" || operation.name === "lstat")) ||
        (identityModules.has(operation.module) && operation.name === "fileIdentity")
      ) {
        context.report({
          node: argument,
          message: `Pathname ${JSON.stringify(sourceCode.getText(argument))} may already belong to a replacement lock. Capture lock identity from the opened descriptor with fstatSync(fd), handle.stat(), or the repository's descriptor-based helper. Close it when ownership ends.`,
        });
      }
    }

    function checkBlock(block: ESTree.Program | ESTree.BlockStatement): void {
      let path: string | undefined;
      for (const statement of block.body) {
        for (const call of statementCalls(statement)) {
          if (call !== undefined && path !== undefined) checkIdentity(call, path);
          path = call === undefined ? undefined : openedPath(call);
        }
      }
    }

    return { Program: checkBlock, BlockStatement: checkBlock };
  },
});
