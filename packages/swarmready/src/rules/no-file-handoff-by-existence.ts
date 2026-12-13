import { defineRule, type ESTree } from "@oxlint/plugins";

import { contains, member, reference, resolve } from "./test-determinism/ast.ts";

type Loop = ESTree.WhileStatement | ESTree.DoWhileStatement | ESTree.ForStatement;

function loop(node: ESTree.Node | null): node is Loop {
  return (
    node?.type === "WhileStatement" ||
    node?.type === "DoWhileStatement" ||
    node?.type === "ForStatement"
  );
}

export default defineRule({
  meta: { type: "problem" },
  create(context) {
    const { sourceCode } = context;

    function retryCallback(node: ESTree.Node): boolean {
      if (node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression")
        return false;
      const call = node.parent;
      if (call.type !== "CallExpression" || !call.arguments.some((argument) => argument === node))
        return false;
      const method = call.callee.type === "Identifier" ? call.callee.name : member(call.callee);
      return method !== undefined && ["waitFor", "waitUntil", "poll"].includes(method);
    }

    function polling(node: ESTree.CallExpression, access: boolean): boolean {
      let child: ESTree.Node = node;
      let guarded = false;
      for (let parent: ESTree.Node | null = node.parent; parent !== null; parent = parent.parent) {
        if (loop(parent)) return child === parent.test || guarded;
        if (parent.type === "ArrowFunctionExpression" || parent.type === "FunctionExpression")
          return retryCallback(parent);
        if (["FunctionDeclaration", "ForInStatement", "ForOfStatement"].includes(parent.type))
          return false;
        if (parent.type === "IfStatement" && child === parent.test) {
          guarded =
            contains(sourceCode, parent.consequent, (part) => part.type === "BreakStatement") ||
            (parent.alternate !== null &&
              contains(sourceCode, parent.alternate, (part) => part.type === "BreakStatement"));
        }
        if (
          access &&
          parent.type === "TryStatement" &&
          child === parent.block &&
          parent.handler !== null
        )
          guarded ||= contains(sourceCode, parent.block, (part) => part.type === "BreakStatement");
        child = parent;
      }
      return false;
    }

    function existenceCall(node: ESTree.CallExpression): string | undefined {
      const api = reference(sourceCode, node.callee);
      if (api !== undefined && ["fs", "fs/promises"].includes(api.module)) {
        const name = api.path.at(-1);
        if (name !== undefined && ["existsSync", "access", "accessSync"].includes(name))
          return name;
      }
      if (node.callee.type !== "MemberExpression" || member(node.callee) !== "exists") return;
      const receiver = resolve(sourceCode, node.callee.object);
      if (receiver.type !== "CallExpression") return;
      const factory = reference(sourceCode, receiver.callee);
      if (factory?.module === "" && factory.path.join(".") === "Bun.file")
        return "Bun.file().exists";
      return undefined;
    }

    return {
      CallExpression(node) {
        const name = existenceCall(node);
        if (name === undefined) return;
        if (!polling(node, name === "access" || name === "accessSync")) return;
        context.report({
          node,
          message: `${name} polls for file existence. Await the writer's IPC readiness message, or publish with an atomic rename and await the writer's completion.`,
        });
      },
    };
  },
});
