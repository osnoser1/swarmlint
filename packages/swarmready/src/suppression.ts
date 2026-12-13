import type { Context, SourceCode } from "@oxlint/plugins";

type Directive = ReturnType<SourceCode["getDisableDirectives"]>["directives"][number];

export function disabledRules(value: string): string[] {
  // Oxlint's native parser accepts a justification separator without surrounding spaces.
  const separator = value.indexOf("--");
  const list = separator === -1 ? value : value.slice(0, separator);
  return list.split(/[,\s]+/u).filter(Boolean);
}

export function reportDisable(
  context: Context,
  directive: Directive,
  rules: string[],
  message: string,
): void {
  const { node } = directive;
  const shortId = context.id.split("/").at(-1) ?? context.id;
  if (
    node.value.trimStart().startsWith("oxlint-") &&
    directive.type !== "disable-next-line" &&
    (rules.length === 0 || rules.includes(context.id) || rules.includes(shortId))
  ) {
    // Oxlint still filters reports covered by native directives, even with ESLint directives off.
    const { line, column } = node.loc.start;
    throw new Error(`${context.filename}:${line}:${column + 1}: ${context.id}: ${message}`);
  }

  context.report({ loc: node.loc, message });
}
