import type { Context, ESTree } from "@oxlint/plugins";

import { type Api, reference, value } from "./ast.ts";

export function timer(
  context: Context,
  node: ESTree.CallExpression,
): { name: string; delay: unknown } | undefined {
  const api = reference(context.sourceCode, node.callee);
  if (api === undefined) return;
  const path = api.path.join(".");
  if (api.module === "timers/promises" && path === "scheduler.yield")
    return { name: path, delay: undefined };
  const slot = delaySlot(api);
  if (slot === undefined) return;
  const delay =
    api.path.at(-1) === "setImmediate"
      ? undefined
      : value(context.sourceCode, node.arguments[slot]);
  return { name: path, delay };
}

function delaySlot({ module, path, promisified }: Api): number | undefined {
  const name = path.at(-1);
  if (module === "timers/promises" && path.join(".") === "scheduler.wait") return 0;
  if (name === undefined || !["setTimeout", "setInterval", "setImmediate"].includes(name)) return;
  if (path.length === 1 && module === "timers/promises") return 0;
  if (path.length === 1 && (module === "timers" || module === ""))
    return promisified === true ? 0 : 1;
  if (
    module === "" &&
    path.length === 2 &&
    ["global", "globalThis", "window"].includes(path[0] ?? "")
  )
    return promisified === true ? 0 : 1;
  return undefined;
}
