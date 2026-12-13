import type { Context, ESTree, RuleOptionsSchema } from "@oxlint/plugins";

const runtimePattern = /\.(?:process|integration|e2e|perf)\.(?:test|spec)\.[cm]?[jt]sx?$/u;

export const positiveMilliseconds = { type: "number" as const, minimum: 0, exclusiveMinimum: true };

export function timingOptions(
  properties: Record<string, typeof positiveMilliseconds> = {},
): RuleOptionsSchema {
  return [
    {
      type: "object",
      properties: {
        runtimeFilePattern: { type: "string", minLength: 1, format: "regex" },
        ...properties,
      },
      additionalProperties: false,
    },
  ];
}

function option(context: Context, key: string): unknown {
  const options = context.options[0];
  return options !== null && typeof options === "object" && !Array.isArray(options)
    ? options[key]
    : undefined;
}

export function runtimeFile(context: Context, defaultPattern = runtimePattern): boolean {
  const pattern = option(context, "runtimeFilePattern");
  if (pattern === undefined) return defaultPattern.test(context.filename);
  if (typeof pattern === "string" && pattern.length > 0) {
    try {
      return new RegExp(pattern, "u").test(context.filename);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw new Error(
    `${context.id}: Set runtimeFilePattern to a nonempty Unicode regular expression.`,
  );
}

export function documented(context: Context, node: ESTree.Node, marker: RegExp): boolean {
  const { sourceCode } = context;
  return sourceCode.getAllComments().some((comment) => {
    if (comment.type !== "Line" || !marker.test(comment.value.trim())) return false;
    if (comment.loc.end.line + 1 !== node.loc.start.line) return false;
    const line = sourceCode.lines[comment.loc.start.line - 1];
    const prefix = sourceCode.lines[node.loc.start.line - 1]?.slice(0, node.loc.start.column);
    return (
      line?.slice(0, comment.loc.start.column).trim() === "" &&
      /^\s*(?:await\s+|return\s+)?$/u.test(prefix ?? "")
    );
  });
}

export function exemption(context: Context, node: ESTree.Node): boolean {
  const rule = context.id.slice("swarmready/".length);
  return documented(context, node, new RegExp(`^timing-exception: ${rule} #[1-9]\\d* \\S`, "u"));
}

export function threshold(context: Context, key: string, fallback: number): number {
  const configured = option(context, key);
  if (configured === undefined) return fallback;
  if (typeof configured === "number" && Number.isFinite(configured) && configured > 0)
    return configured;
  throw new Error(`${context.id}: Set ${key} to a positive finite number of milliseconds.`);
}
