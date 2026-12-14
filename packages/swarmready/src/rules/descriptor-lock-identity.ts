import { defineRule, type ESTree, type SourceCode, type Visitor } from "@oxlint/plugins";

import { unwrap } from "./process/kill.ts";
import { contains, member, reference, resolve, value, variable } from "./test-determinism/ast.ts";

type Node = ESTree.Node;
type Block = ESTree.Program | ESTree.BlockStatement;
const exclusiveModes = new Set(["wx", "wx+", "ax", "ax+"]);
const syncLookups = new Set(["statSync", "lstatSync", "promises.stat", "promises.lstat"]);
const promiseLookups = new Set(["stat", "lstat"]);
const identityFields = new Set(["ino", "dev"]);
const fsModules = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises"]);
const openImports = new Set(["open", "openSync", "promises", "promises.open"]);
// Escape introducers and line continuations that can encode part of a name or flag.
const encodedEscape = String.raw`ux1-7\r\n\u2028\u2029`;
const escapedOperation = new RegExp(String.raw`\\[opeSyc${encodedEscape}]`, "u");
const escapedMode = new RegExp(String.raw`['"\x60](?:[aw][x\\]|\\[aw${encodedEscape}])`, "u");
const escapedFlag = new RegExp(String.raw`['"](?:O[A-Z_]*)?\\[${encodedEscape}A-Z_]`, "u");

function importsOpen(node: ESTree.ImportDeclaration): boolean {
  if (!fsModules.has(node.source.value)) return false;
  return node.specifiers.some((entry) => {
    if (entry.type !== "ImportSpecifier") return true;
    const name = entry.imported.type === "Identifier" ? entry.imported.name : entry.imported.value;
    return openImports.has(name);
  });
}

function mayLoadFs(specifier: Node | undefined): boolean {
  return (
    specifier?.type !== "Literal" ||
    (typeof specifier.value === "string" && fsModules.has(specifier.value))
  );
}

function mayUseExclusiveFlags(text: string): boolean {
  // Literal and template modes start with wx or ax after decoding escapes.
  if (escapedMode.test(text)) return true;
  // Numeric flags need a bitwise OR and an O_CREAT identifier or string key.
  return (
    text.includes("|") &&
    (text.includes("O_CREAT") || text.includes("\\u") || escapedFlag.test(text))
  );
}

function visitFsBlocks(text: string, checkBlock: (block: Block) => void): Visitor {
  let hasFsSource = false;
  const blocks: Block[] = [];
  // CommonJS loader identifiers can contain Unicode escapes.
  const mayRequire = text.includes("require") || text.includes("\\u");
  return {
    ImportDeclaration(node) {
      hasFsSource ||= importsOpen(node);
    },
    ImportExpression(node) {
      hasFsSource ||= mayLoadFs(node.source);
    },
    ...(mayRequire && {
      "CallExpression[callee.name='require']"(node: ESTree.CallExpression) {
        hasFsSource ||= mayLoadFs(node.arguments[0]);
      },
    }),
    Program(block) {
      blocks.push(block);
    },
    BlockStatement(block) {
      blocks.push(block);
    },
    "Program:exit"() {
      // Finish finding module sources before walking blocks in their original order.
      if (!hasFsSource) return;
      for (const block of blocks) checkBlock(block);
    },
  };
}

function flagConstants(source: SourceCode, input: Node): Set<string> {
  const found = new Set<string>();
  const seen = new Set<Node>();
  const pending = [input];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    const node = resolve(source, entry);
    if (seen.has(node)) continue;
    seen.add(node);
    if (node.type === "BinaryExpression" && node.operator === "|") {
      pending.push(node.left, node.right);
      continue;
    }
    const api = reference(source, node);
    const [namespace, flag] = api?.path ?? [];
    if (api?.module === "fs" && namespace === "constants" && flag !== undefined) found.add(flag);
  }
  return found;
}

function exclusive(source: SourceCode, flags: Node | undefined): boolean {
  if (flags === undefined) return false;
  const node = resolve(source, flags);
  if (node.type === "Literal" || node.type === "TemplateLiteral") {
    const mode = value(source, node);
    return typeof mode === "string" && exclusiveModes.has(mode);
  }
  if (
    node.type !== "MemberExpression" &&
    (node.type !== "BinaryExpression" || node.operator !== "|")
  )
    return false;
  const constants = flagConstants(source, node);
  return constants.has("O_CREAT") && constants.has("O_EXCL");
}

function stableAlias(source: SourceCode, input: Node): Node | undefined {
  const init = unwrap(input);
  if (init?.type === "Literal" || init?.type === "TemplateLiteral") return init;
  if (init?.type !== "Identifier") return;
  const binding = variable(source, init);
  const refs = binding?.references ?? source.getScope(init).through;
  if (!refs.some((ref) => ref.identifier.name === init.name && ref.isWrite() && !ref.init))
    return init;
  return undefined;
}

function constPathAlias(source: SourceCode, declaration: Node | undefined): Node | undefined {
  if (
    declaration?.type === "VariableDeclarator" &&
    declaration.parent.type === "VariableDeclaration" &&
    declaration.parent.kind === "const" &&
    declaration.init !== null
  )
    return stableAlias(source, declaration.init);
  return undefined;
}

function pathKey(source: SourceCode, input: Node, depth = 0): string | undefined {
  const node = unwrap(input);
  if (node === undefined || depth >= 20) return;
  if (node.type === "Identifier") {
    const binding = variable(source, node);
    const declaration = binding?.defs[0]?.node;
    const alias = constPathAlias(source, declaration);
    if (alias !== undefined) return pathKey(source, alias, depth + 1);
    return declaration === undefined
      ? `global:${node.name}`
      : `binding:${declaration.range[0]}:${node.name}`;
  }
  if (node.type === "ThisExpression") return "this";
  if (node.type === "Literal" || node.type === "TemplateLiteral") {
    const literal = value(source, node);
    return typeof literal === "string" ? JSON.stringify(literal) : undefined;
  }
  if (node.type !== "MemberExpression") return;
  const object = pathKey(source, node.object, depth + 1);
  const name = member(node);
  const key = name === undefined ? pathKey(source, node.property, depth + 1) : JSON.stringify(name);
  if (object !== undefined && key !== undefined) return `${object}[${key}]`;
  return undefined;
}

function expressionOf(statement: Node): Array<{ value: Node | null; target?: Node }> {
  if (statement.type === "VariableDeclaration") {
    return statement.declarations.map(({ init, id }) => ({ value: init, target: id }));
  }
  if (statement.type === "ReturnStatement") return [{ value: statement.argument }];
  if (statement.type !== "ExpressionStatement") return [];
  const node = statement.expression;
  return node.type === "AssignmentExpression" && node.operator === "="
    ? [{ value: node.right, target: node.left }]
    : [{ value: node }];
}

function awaited(input: Node): Node | undefined {
  const outer = unwrap(input);
  return outer?.type === "AwaitExpression" ? unwrap(outer.argument) : outer;
}

function possibleOpen(callee: Node): boolean {
  const node = unwrap(callee);
  return node?.type !== "MemberExpression" || ["open", "openSync"].includes(member(node) ?? "");
}

function openedPath(source: SourceCode, input: Node): string | undefined {
  const call = awaited(input);
  if (call?.type !== "CallExpression") return;
  if (!possibleOpen(call.callee)) return;
  const [path, flags] = call.arguments;
  if (path === undefined || !exclusive(source, flags)) return;
  const api = reference(source, call.callee);
  const name = api?.path.join(".");
  const asyncOpen =
    (api?.module === "fs/promises" && name === "open") ||
    (api?.module === "fs" && name === "promises.open");
  if (
    (api?.module === "fs" && name === "openSync") ||
    (asyncOpen && unwrap(input)?.type === "AwaitExpression")
  )
    return pathKey(source, path);
  return undefined;
}

function pathnameLookup(
  source: SourceCode,
  input: Node,
  identityModules: Set<string>,
): ESTree.CallExpression | undefined {
  const node = awaited(input);
  if (node?.type === "MemberExpression" && identityFields.has(member(node) ?? ""))
    return pathnameLookup(source, node.object, identityModules);
  if (node?.type !== "CallExpression") return;
  const api = reference(source, node.callee);
  const name = api?.path.join(".");
  if (
    (api?.module === "fs" && syncLookups.has(name ?? "")) ||
    (api?.module === "fs/promises" && promiseLookups.has(name ?? "")) ||
    (api !== undefined && identityModules.has(api.module) && name === "fileIdentity")
  )
    return node;
  return undefined;
}

function lookupInputs(source: SourceCode, input: Node): Node[] {
  const call = awaited(input);
  if (call?.type !== "CallExpression") return [input];
  const api = reference(source, call.callee);
  const [list] = call.arguments;
  return api?.module === "" &&
    api.path.join(".") === "Promise.all" &&
    list?.type === "ArrayExpression"
    ? list.elements.filter((entry) => entry !== null)
    : [input];
}

type Acquisition = { path: string; descriptor: string | undefined };

function interruptsAcquisition(source: SourceCode, input: Node, active: Acquisition): boolean {
  return contains(source, input, (node) => {
    if (
      node.type === "AssignmentExpression" ||
      node.type === "UpdateExpression" ||
      node.type === "ConditionalExpression" ||
      node.type === "LogicalExpression" ||
      (node.type === "UnaryExpression" && node.operator === "delete")
    )
      return true;
    if (node.type !== "CallExpression") return false;
    if (
      node.callee.type === "MemberExpression" &&
      pathKey(source, node.callee.object) === active.descriptor &&
      active.descriptor !== undefined
    )
      return true;
    return node.arguments.some((argument) => {
      const key = pathKey(source, argument);
      return key !== undefined && (key === active.descriptor || key === active.path);
    });
  });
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
    const { sourceCode } = context;
    // Escaped identifiers or string keys can spell the operation without its raw name.
    if (!sourceCode.text.includes("open") && !escapedOperation.test(sourceCode.text)) return {};
    if (!mayUseExclusiveFlags(sourceCode.text)) return {};
    const option = context.options.at(0) as { identityModules?: string[] } | undefined;
    let identityModules: Set<string> | undefined;

    function capturesPath(input: Node, active: Acquisition): boolean {
      for (const candidate of lookupInputs(sourceCode, input)) {
        identityModules ??= new Set(option?.identityModules);
        const argument = pathnameLookup(sourceCode, candidate, identityModules)?.arguments[0];
        if (argument !== undefined && pathKey(sourceCode, argument) === active.path) {
          context.report({
            node: argument,
            message: `Pathname ${JSON.stringify(sourceCode.getText(argument))} may already belong to a replacement lock. Capture lock identity from the opened descriptor with fstatSync(fd), handle.stat(), or the repository's descriptor-based helper. Close it when ownership ends.`,
          });
          return true;
        }
        if (interruptsAcquisition(sourceCode, candidate, active)) break;
      }
      return false;
    }

    function checkBlock(block: Block, inherited?: Acquisition) {
      let active = inherited;
      for (const statement of block.body) {
        if (statement.type === "TryStatement" && active !== undefined) {
          checkBlock(statement.block, active);
          active = undefined;
          continue;
        }
        const expressions = expressionOf(statement);
        if (expressions.length === 0) {
          if (statement.type !== "EmptyStatement") active = undefined;
          continue;
        }
        for (const { value: input, target } of expressions) {
          if (input === null) continue;
          const path = openedPath(sourceCode, input);
          if (path !== undefined) {
            // The normal visitor checks acquisitions begun inside this block.
            if (inherited !== undefined) return;
            active = {
              path,
              descriptor: target === undefined ? undefined : pathKey(sourceCode, target),
            };
            continue;
          }
          if (
            active !== undefined &&
            (capturesPath(input, active) ||
              interruptsAcquisition(sourceCode, input, active) ||
              (target !== undefined && statement.type === "ExpressionStatement"))
          )
            active = undefined;
        }
      }
    }

    return visitFsBlocks(sourceCode.text, checkBlock);
  },
});
