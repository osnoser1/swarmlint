import type { Comment, Context } from "@oxlint/plugins";

import { normalizeRuleId } from "./rule-id.ts";

export const reasonRule = "swarmready/require-suppression-reason";
export const policyRule = "swarmready/no-policy-suppression";

type Suppression = {
  node: Comment;
  rules: string[];
  hasReason: boolean;
};

const prefix = /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?=\s|$)/u;
// The JS API skips multiline disable-line comments and parses fewer separators
// than Oxlint's native disable-directive matcher.
const nativeSeparator = /--|(?<=\s)-(?=\s)/u;

export function getSuppression(node: Comment): Suppression | undefined {
  if (node.type === "Shebang") return;
  const match = prefix.exec(node.value);
  if (match === null) return;
  const tail = node.value.slice(match[0].length);
  const separator = nativeSeparator.exec(tail);
  const list = tail.slice(0, separator?.index);
  const hasReason =
    separator?.[0] === "--" && /\s$/u.test(list) && /^\s+\S/u.test(tail.slice(separator.index + 2));
  return {
    node,
    rules: list
      .split(/[,\s]+/u)
      .filter(Boolean)
      .map(normalizeRuleId),
    hasReason,
  };
}

export function reportDisable(
  context: Pick<Context, "report"> & {
    filename?: string;
    sourceCode: Pick<Context["sourceCode"], "lines">;
  },
  directive: Suppression,
  message: string,
): void {
  // A neighboring directive can suppress a report at the comment edge.
  // Oxlint 1.97's disable ranges exclude the zero-width position at EOF.
  const { lines } = context.sourceCode;
  const end = { line: lines.length, column: (lines.at(-1) ?? "").length };
  const { line, column } = directive.node.loc.start;
  context.report({
    loc: { start: end, end },
    message: `${message} Directive at ${line}:${column + 1}${/\.(?:vue|svelte|astro)$/iu.test(context.filename ?? "") ? " in the <script> block" : ""}.`,
  });
}
