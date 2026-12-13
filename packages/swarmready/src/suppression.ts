import type { Comment, Context } from "@oxlint/plugins";

import { disablesRule, normalizeRuleId } from "./rule-id.ts";

export const reasonRule = "swarmready/require-suppression-reason";
export const policyRule = "swarmready/no-policy-suppression";

type Suppression = { node: Comment; nextLine: boolean; rules: string[]; hasReason: boolean };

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
    nextLine: match[1] === "disable-next-line",
    rules: list
      .split(/[,\s]+/u)
      .filter(Boolean)
      .map(normalizeRuleId),
    hasReason,
  };
}

export function reportDisable(context: Context, directive: Suppression, message: string): void {
  const { node } = directive;
  if (!directive.nextLine && disablesRule(directive.rules, normalizeRuleId(context.id))) {
    // Oxlint can filter reports from either prefix. Throw when a directive can
    // suppress this diagnostic because the JS rule context has no config flags.
    const { line, column } = node.loc.start;
    throw new Error(`${context.filename}:${line}:${column + 1}: ${context.id}: ${message}`);
  }
  context.report({ loc: node.loc, message });
}
