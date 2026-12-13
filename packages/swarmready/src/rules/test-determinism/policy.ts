import type { Context, ESTree } from "@oxlint/plugins";

export const runtimeFile = /\.(?:process|integration|e2e|perf)\.(?:test|spec)\.[cm]?[jt]sx?$/u;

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
  const option = context.options[0];
  const optionValue =
    option !== null && typeof option === "object" && !Array.isArray(option)
      ? option[key]
      : undefined;
  const envKey = key === "minTimeoutMs" ? "AO_TEST_MIN_TIMEOUT_MS" : "AO_TEST_MAX_FIXED_SLEEP_MS";
  const env = process.env[envKey];
  const configured = optionValue === undefined && env !== undefined ? Number(env) : optionValue;
  if (configured === undefined) return fallback;
  if (typeof configured === "number" && Number.isFinite(configured) && configured > 0)
    return configured;
  throw new Error(
    `${context.id}: Set ${key} or ${envKey} to a positive finite number of milliseconds.`,
  );
}
