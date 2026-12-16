import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins";

import { unwrap } from "./process/kill.ts";
import { member, resolve, value } from "./test-determinism/ast.ts";

const defaults = [
  "Emulation.setTouchEmulationEnabled",
  "Emulation.setEmitTouchEventsForMouse",
  "Emulation.clearDeviceMetricsOverride",
];
type Options = { methods?: string[]; allowedFiles?: string[]; allowedFunctions?: string[] };

function call(input: ESTree.Node | undefined, name: string): ESTree.CallExpression | undefined {
  if (input === undefined) return;
  let node = unwrap(input);
  if (node?.type === "AwaitExpression") node = unwrap(node.argument);
  if (node?.type === "CallExpression" && member(unwrap(node.callee)) === name) return node;
  return undefined;
}

function isolated(source: SourceCode, receiver: ESTree.Node, site: ESTree.Node): boolean {
  const session = call(resolve(source, receiver), "newCDPSession");
  const sessionCallee = session && unwrap(session.callee);
  if (sessionCallee?.type !== "MemberExpression") return false;
  const context = sessionCallee.object;
  if (context.type !== "Identifier") return false;
  const creation = call(resolve(source, context), "newContext");
  if (!creation) return false;
  // Require the context to be created in the same test callback and closed in finally.
  let ancestor: ESTree.Node | null = site.parent;
  while (
    ancestor &&
    ancestor.type !== "ArrowFunctionExpression" &&
    ancestor.type !== "FunctionExpression"
  )
    ancestor = ancestor.parent;
  if (
    !ancestor ||
    ancestor.parent.type !== "CallExpression" ||
    !/^(?:test|it)(?:\.|$)/u.test(source.getText(ancestor.parent.callee))
  )
    return false;
  let owner: ESTree.Node | null = creation.parent;
  while (
    owner &&
    owner !== ancestor &&
    owner.type !== "ArrowFunctionExpression" &&
    owner.type !== "FunctionExpression"
  )
    owner = owner.parent;
  if (owner !== ancestor) return false;
  let block: ESTree.Node | null = site.parent;
  while (block && block !== ancestor) {
    if (
      block.type === "TryStatement" &&
      block.finalizer &&
      block.block.range[0] <= site.range[0] &&
      site.range[1] <= block.block.range[1]
    ) {
      return block.finalizer.body.some((statement) => {
        if (
          statement.type !== "ExpressionStatement" ||
          statement.expression.type !== "AwaitExpression"
        )
          return false;
        const close = call(statement.expression, "close");
        const closeCallee = close && unwrap(close.callee);
        return (
          closeCallee?.type === "MemberExpression" &&
          closeCallee.object.type === "Identifier" &&
          closeCallee.object.name === context.name &&
          resolve(source, closeCallee.object) === resolve(source, context)
        );
      });
    }
    block = block.parent;
  }
  return false;
}

export default defineRule({
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: {
          methods: { type: "array", items: { type: "string" }, uniqueItems: true },
          allowedFiles: { type: "array", items: { type: "string" }, uniqueItems: true },
          allowedFunctions: { type: "array", items: { type: "string" }, uniqueItems: true },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = (context.options[0] ?? {}) as Options;
    const methods = new Set(options.methods ?? defaults);
    const filename = context.filename.replaceAll("\\", "/");
    if (
      options.allowedFiles?.some((file) => filename === file || filename.endsWith(`/${file}`)) ===
      true
    )
      return {};
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (callee?.type !== "MemberExpression" || member(callee) !== "send") return;
        const method = value(context.sourceCode, node.arguments[0]);
        if (typeof method !== "string" || !methods.has(method)) return;
        let parent: ESTree.Node | null = node.parent;
        while (parent) {
          if (
            (parent.type === "FunctionDeclaration" || parent.type === "FunctionExpression") &&
            parent.id &&
            options.allowedFunctions?.includes(parent.id.name) === true
          )
            return;
          if (
            (parent.type === "ArrowFunctionExpression" || parent.type === "FunctionExpression") &&
            parent.parent.type === "VariableDeclarator" &&
            parent.parent.id.type === "Identifier" &&
            options.allowedFunctions?.includes(parent.parent.id.name) === true
          )
            return;
          parent = parent.parent;
        }
        if (isolated(context.sourceCode, callee.object, node)) return;
        context.report({
          node,
          message: `Target-wide CDP command ${method} can affect shared tests. Use a per-test browser context, document-scoped simulation (matchMedia or CSS media overrides), or an isolated project.`,
        });
      },
    };
  },
});
