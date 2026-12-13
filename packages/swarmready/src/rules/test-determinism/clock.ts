import type { Context, ESTree } from "@oxlint/plugins";

import { contains, property, reference, value } from "./ast.ts";

function clockOperation(context: Context, statement: ESTree.Node): string | undefined {
  if (statement.type !== "ExpressionStatement" || statement.expression.type !== "CallExpression")
    return;
  const call = statement.expression;
  const api = reference(context.sourceCode, call.callee);
  if (api === undefined) return;
  const path = api.path.join(".");
  if (
    (api.module === "test-context" || api.module === "node:test") &&
    path.startsWith("mock.timers.")
  )
    return path;
  if (["vitest", "@jest/globals", ""].includes(api.module) && /^(?:vi|jest)\./u.test(path))
    return path;
  return undefined;
}

function covers(context: Context, statement: ESTree.Node, name: string): boolean {
  if (statement.type !== "ExpressionStatement" || statement.expression.type !== "CallExpression")
    return false;
  const call = statement.expression;
  const operation = clockOperation(context, statement);
  if (operation === "vi.useFakeTimers" || operation === "jest.useFakeTimers") {
    return (
      property(call.arguments[0], "toFake") === undefined &&
      property(call.arguments[0], "doNotFake") === undefined
    );
  }
  if (operation !== "mock.timers.enable") return false;
  const apis = property(call.arguments[0], "apis")?.value;
  return (
    apis === undefined ||
    (apis.type === "ArrayExpression" &&
      apis.elements.some((entry) => entry !== null && value(context.sourceCode, entry) === name))
  );
}

function statementInBlock(
  node: ESTree.Node,
): { block: ESTree.BlockStatement; index: number } | undefined {
  let child = node;
  for (let parent: ESTree.Node | null = node.parent; parent !== null; parent = parent.parent) {
    if (parent.type === "BlockStatement")
      return { block: parent, index: parent.body.findIndex((statement) => statement === child) };
    if (
      ["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(parent.type)
    )
      return;
    child = parent;
  }
  return undefined;
}

export function controlledDate(
  context: Context,
  sample: ESTree.Node,
  assertion: ESTree.Node,
): boolean {
  const sampled = statementInBlock(sample);
  const checked = statementInBlock(assertion);
  if (sampled === undefined || checked === undefined || sampled.block !== checked.block)
    return false;
  let setup: ESTree.Statement | undefined;
  let advances = false;
  for (const [index, statement] of sampled.block.body.slice(0, checked.index).entries()) {
    const operation = clockOperation(context, statement);
    if (/\.(?:enable|reset|useFakeTimers|useRealTimers)$/u.test(operation ?? "")) {
      if (index >= sampled.index || !covers(context, statement, "Date")) setup = undefined;
      else setup = statement;
      advances = false;
    }
    if (setup !== undefined && advancesClock(context, setup, statement)) advances = true;
  }
  return advances;
}

function advancesClock(context: Context, setup: ESTree.Node, next: ESTree.Node): boolean {
  const setupOperation = clockOperation(context, setup);
  const advance = clockOperation(context, next);
  if (setupOperation === undefined || advance === undefined) return false;
  const clock = setupOperation.slice(0, setupOperation.lastIndexOf("."));
  return (
    advance.startsWith(`${clock}.`) &&
    /\.(?:tick|runAll|advanceTimersByTime|runAllTimers)$/u.test(advance)
  );
}

export function controlled(context: Context, node: ESTree.CallExpression, name: string): boolean {
  const api = reference(context.sourceCode, node.callee);
  if (api?.module !== "" || api.promisified === true) return false;
  let statement: ESTree.Node = node;
  while (
    statement.parent !== null &&
    statement.parent.type !== "BlockStatement" &&
    ["ExpressionStatement", "VariableDeclaration", "VariableDeclarator"].includes(
      statement.parent.type,
    )
  ) {
    statement = statement.parent;
  }
  if (
    statement.parent?.type !== "BlockStatement" ||
    !["VariableDeclaration", "ExpressionStatement"].includes(statement.type)
  )
    return false;
  if (contains(context.sourceCode, statement, (part) => part.type === "AwaitExpression"))
    return false;
  const statements = statement.parent.body;
  const at = statements.findIndex((entry) => entry === statement);
  const before = statements
    .slice(0, at)
    .filter((entry) =>
      /\.(?:enable|reset|useFakeTimers|useRealTimers)$/u.test(clockOperation(context, entry) ?? ""),
    );
  const setup = before.at(-1);
  if (setup === undefined || !covers(context, setup, name.split(".").at(-1) ?? name)) return false;
  const next = statements[at + 1];
  return next !== undefined && advancesClock(context, setup, next);
}
