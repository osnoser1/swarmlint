import type { Comment, Context } from "@oxlint/plugins";

import { disablesRule, normalizeRuleId } from "./rule-id.ts";

export const reasonRule = "swarmready/require-suppression-reason";
export const policyRule = "swarmready/no-policy-suppression";

type Suppression = {
  node: Comment;
  native: boolean;
  nextLine: boolean;
  rules: string[];
  hasReason: boolean;
};

const prefix = /^\s*(oxlint|eslint)-(disable(?:-next-line|-line)?)(?=\s|$)/u;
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
    native: match[1] === "oxlint",
    nextLine: match[2] === "disable-next-line",
    rules: list
      .split(/[,\s]+/u)
      .filter(Boolean)
      .map(normalizeRuleId),
    hasReason,
  };
}

export function reportDisable(context: Context, directive: Suppression, message: string): void {
  const { node } = directive;
  if (
    directive.native &&
    !directive.nextLine &&
    disablesRule(directive.rules, normalizeRuleId(context.id))
  ) {
    // Native directives can hide this diagnostic. The presets disable ESLint
    // directive handling, so those directives can use normal reports.
    const { line, column } = node.loc.start;
    throw new Error(`${context.filename}:${line}:${column + 1}: ${context.id}: ${message}`);
  }
  context.report({ loc: node.loc, message });
}
