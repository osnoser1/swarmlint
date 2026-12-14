import type { Node, Program } from "oxc-parser";
import { parseSync } from "oxc-parser";

export const unresolvedSpread = Symbol("unresolved spread");

type Constants = Map<string, Node>;
const literalWrappers = new Set(["defineConfig", "definePlugin"]);

export function scriptConfig(file: string, text: string): unknown {
  const parsed = parseSync(file, text);
  if (parsed.errors.length > 0) return undefined;
  const { program } = parsed;
  return literal(configExport(program), constants(program));
}

export function sourceComments(file: string, text: string): string[] {
  return parseSync(file, text).comments.map(({ start, end }) => text.slice(start, end));
}

function constants(program: Program): Constants {
  const result: Constants = new Map();
  for (const statement of program.body) {
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const") continue;
    for (const { id, init } of statement.declarations) {
      if (id.type === "Identifier" && init !== null) result.set(id.name, init);
    }
  }
  return result;
}

function configExport(program: Program): Node | undefined {
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") return statement.declaration;
    if (statement.type !== "ExpressionStatement") continue;
    const assignment = statement.expression;
    if (assignment.type !== "AssignmentExpression" || assignment.operator !== "=") continue;
    const { left } = assignment;
    if (
      left.type === "MemberExpression" &&
      left.object.type === "Identifier" &&
      left.object.name === "module" &&
      propertyName(left.property, left.computed) === "exports"
    )
      return assignment.right;
  }
  return undefined;
}

function propertyName(node: Node, computed: boolean): string | undefined {
  if (!computed && node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
}

function literal(node: Node | null | undefined, bindings: Constants): unknown {
  if (!node) return undefined;
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "TSNonNullExpression" ||
    node.type === "ParenthesizedExpression"
  )
    return literal(node.expression, bindings);
  if (
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    literalWrappers.has(node.callee.name)
  ) {
    return literal(node.arguments[0], bindings);
  }
  if (node.type === "Identifier") {
    const binding = bindings.get(node.name);
    if (binding === undefined) return undefined;
    const remaining = new Map(bindings);
    remaining.delete(node.name);
    return literal(binding, remaining);
  }
  if (node.type === "ObjectExpression") return literalObject(node.properties, bindings);
  if (node.type === "ArrayExpression") {
    return node.elements.flatMap((element) => {
      if (element?.type !== "SpreadElement") return [literal(element, bindings)];
      const spread = literal(element.argument, bindings);
      if (Array.isArray(spread)) return spread as unknown[];
      if (typeof spread === "string") return Array.from(spread);
      return [unresolvedSpread];
    });
  }
  if (
    node.type === "Literal" &&
    typeof node.value !== "bigint" &&
    !(node.value instanceof RegExp)
  ) {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked;
  }
  return undefined;
}

function literalObject(
  properties: Extract<Node, { type: "ObjectExpression" }>["properties"],
  bindings: Constants,
): Record<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const property of properties) {
    if (property.type === "SpreadElement") {
      const spread = literal(property.argument, bindings);
      if (spread !== null && typeof spread === "object" && !Array.isArray(spread)) {
        for (const [key, value] of Object.entries(spread)) fields.set(key, value);
      }
      continue;
    }
    const key = propertyName(property.key, property.computed);
    if (key !== undefined) fields.set(key, literal(property.value, bindings));
  }
  return Object.fromEntries(fields);
}
