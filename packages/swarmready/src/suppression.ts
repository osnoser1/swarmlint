import type { Comment, Context } from "@oxlint/plugins";

import { normalizeRuleId } from "./rule-id.ts";

export const reasonRule = "swarmready/require-suppression-reason";
export const policyRule = "swarmready/no-policy-suppression";

type Suppression = {
  node: Comment;
  form: string;
  rules: string[];
  hasReason: boolean;
};

const prefix = /^\s*(?:oxlint|eslint)-(disable(?:-next-line|-line)?)(?=\s|$)/u;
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
    form: match[1] ?? "disable",
    rules: list
      .split(/[,\s]+/u)
      .filter(Boolean)
      .map(normalizeRuleId),
    hasReason,
  };
}

export function reportDisable(
  context: Pick<Context, "report">,
  directive: Suppression,
  message: string,
): void {
  const { loc } = directive.node;
  // Oxlint 1.97 excludes these edges from the directive's suppression range.
  // Next-line directives already leave the entire comment outside that range.
  switch (directive.form) {
    case "disable":
      context.report({ loc: { start: loc.start, end: loc.start }, message });
      break;
    case "disable-line":
      context.report({ loc: { start: loc.end, end: loc.end }, message });
      break;
    default:
      context.report({ loc, message });
  }
}
