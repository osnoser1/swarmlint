// Oxlint 1.97 normalizes built-in plugin names before resolving rules. Its
// disable-directive matcher also matches built-in rules by their final segment.
const builtInPlugins = new Map([
  ["@next/next", "nextjs"],
  ["eslint", "eslint"],
  ["deepscan", "oxc"],
  ["oxc", "oxc"],
  ["import", "import"],
  ["import-x", "import"],
  ["jest", "jest"],
  ["jsdoc", "jsdoc"],
  ["jsx_a11y", "jsx-a11y"],
  ["jsx-a11y", "jsx-a11y"],
  ["jsx-a11y-x", "jsx-a11y"],
  ["jsx_a11y-x", "jsx-a11y"],
  ["n", "node"],
  ["node", "node"],
  ["next", "nextjs"],
  ["nextjs", "nextjs"],
  ["promise", "promise"],
  ["react", "react"],
  ["react-hooks", "react"],
  ["react_hooks", "react"],
  ["react-perf", "react-perf"],
  ["react_perf", "react-perf"],
  ["typescript", "typescript"],
  ["typescript-eslint", "typescript"],
  ["typescript_eslint", "typescript"],
  ["unicorn", "unicorn"],
  ["vitest", "vitest"],
  ["vue", "vue"],
]);

export function normalizePluginName(name: string): string {
  const plugin = name
    .replace(/\/(?:eslint|oxlint)-plugin$/u, "")
    .replace(/(^|\/)(?:eslint|oxlint)-plugin-/u, "$1");
  return builtInPlugins.get(plugin) ?? builtInPlugins.get(plugin.replace(/^@/u, "")) ?? plugin;
}

export function normalizeRuleId(id: string): string {
  const slash = id.lastIndexOf("/");
  if (slash === -1) return id;
  return `${normalizePluginName(id.slice(0, slash))}${id.slice(slash)}`;
}

export function disablesRule(ruleIds: string[], id: string): boolean {
  if (ruleIds.length === 0) return true;
  const slash = id.lastIndexOf("/");
  const name = id.slice(slash + 1);
  const native = slash !== -1 && builtInPlugins.has(id.slice(0, slash));
  return ruleIds.some(
    (rule) => rule === id || rule === name || (native && rule.endsWith(`/${name}`)),
  );
}
