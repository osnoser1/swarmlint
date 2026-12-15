import { protectedRules } from "../policy.ts";
import { policyRule } from "../suppression.ts";
import {
  canonicalJson,
  object,
  ruleId,
  type Config,
  type Override,
  type Rules,
  type Severity,
} from "./config.ts";

function policy(rules: Rules): Set<string> {
  const options = rules.get(policyRule)?.options[0];
  return new Set(
    [...protectedRules(object(options) ? options["rules"] : undefined, policyRule).keys()].map(
      ruleId,
    ),
  );
}

type Outcome = Severity | "unset";
type Scope = [files: string[], excludeFiles: string[]];
type Change =
  | ["rule", rule: string, head: Outcome]
  | ["override", rule: string, head: Outcome, ...Scope]
  | ["options", rule: string, base: unknown[], head: unknown[], ...scope: [] | Scope]
  | ["plugin", plugin: string, ...scope: [] | Scope]
  | ["ignore", pattern: string, ...action: [] | ["removed"]]
  | ["protected", rule: string, ...scope: [] | Scope];

function scopeOf({ files, excludeFiles }: Override): Scope {
  return [files, excludeFiles];
}

function scopedRules(config: Config): Map<string, Override> {
  const scopes = new Map<string, Override>();
  for (const entry of config.overrides) {
    const key = JSON.stringify(scopeOf(entry));
    const previous = scopes.get(key);
    scopes.set(key, {
      ...entry,
      rules: new Map([...(previous?.rules ?? []), ...entry.rules]),
      plugins: new Set([...(previous?.plugins ?? []), ...entry.plugins]),
    });
  }
  return scopes;
}

function disables(config: Config, protectedIds: Set<string>): Map<string, Change> {
  const result = new Map<string, Change>();
  for (const entry of config.overrides) {
    for (const [rule, { severity }] of entry.rules) {
      if (severity !== "off" || !protectedIds.has(rule)) continue;
      const change: Change = ["override", rule, "off", ...scopeOf(entry)];
      result.set(JSON.stringify(change), change);
    }
  }
  return result;
}

export function regressions(base: Config, head: Config): Map<string, Change> {
  const oldPolicy = policy(base.rules);
  const newPolicy = policy(head.rules);
  const before = scopedRules(base);
  const after = scopedRules(head);
  const scopes = new Map([...before, ...after]);
  for (const entry of before.values()) {
    if (!entry.rules.has(policyRule)) continue;
    for (const rule of policy(entry.rules)) oldPolicy.add(rule);
  }
  const ids = new Set([...oldPolicy, ...newPolicy]);
  const protectedPlugins = new Set([...ids].map((rule) => rule.slice(0, rule.lastIndexOf("/"))));
  const output = new Map<string, Change>();
  const add = (change: Change) => output.set(canonicalJson(change), change);
  function compareOptions(rule: string, old: unknown[], current: unknown[], ...scope: [] | Scope) {
    if (canonicalJson(old) !== canonicalJson(current))
      add(["options", rule, old, current, ...scope]);
  }

  for (const plugin of base.plugins) {
    if (protectedPlugins.has(plugin) && !head.plugins.has(plugin)) add(["plugin", plugin]);
  }
  for (const rule of policy(base.rules)) {
    if (!newPolicy.has(rule)) add(["protected", rule]);
  }
  for (const rule of ids) {
    const old = base.rules.get(rule);
    const current = head.rules.get(rule);
    const severity = current?.severity ?? "unset";
    if (old?.severity === "error" && severity !== "error") add(["rule", rule, severity]);
    compareOptions(rule, old?.options ?? [], current?.options ?? []);
  }

  const oldDisables = disables(base, ids);
  for (const [key, change] of disables(head, ids)) {
    if (!oldDisables.has(key)) add(change);
  }

  for (const [key, entry] of scopes) {
    const oldScope = before.get(key);
    const newScope = after.get(key);
    const old = oldScope?.rules ?? new Map<string, never>();
    const current = newScope?.rules ?? new Map<string, never>();
    for (const plugin of oldScope?.plugins ?? []) {
      if (!protectedPlugins.has(plugin) || base.plugins.has(plugin)) continue;
      if (!head.plugins.has(plugin) && newScope?.plugins.has(plugin) !== true) {
        add(["plugin", plugin, ...scopeOf(entry)]);
      }
    }
    for (const rule of ids) {
      // The root change already accounts for scopes that inherit it on both sides.
      if (!old.has(rule) && !current.has(rule)) continue;
      const oldRule = old.get(rule) ?? base.rules.get(rule);
      const newRule = current.get(rule) ?? head.rules.get(rule);
      const severity = newRule?.severity ?? "unset";
      if (oldRule?.severity === "error" && severity !== "error") {
        add(["override", rule, severity, ...scopeOf(entry)]);
      }
      compareOptions(rule, oldRule?.options ?? [], newRule?.options ?? [], ...scopeOf(entry));
    }

    if (!old.has(policyRule) && !current.has(policyRule)) continue;
    const oldScopedPolicy = old.has(policyRule) ? policy(old) : policy(base.rules);
    const newScopedPolicy = current.has(policyRule) ? policy(current) : newPolicy;
    for (const rule of oldScopedPolicy) {
      if (!newScopedPolicy.has(rule)) add(["protected", rule, ...scopeOf(entry)]);
    }
  }

  const oldIgnores = new Set(base.ignorePatterns);
  const newIgnores = new Set(head.ignorePatterns);
  for (const pattern of newIgnores) {
    if (!oldIgnores.has(pattern)) add(["ignore", pattern]);
  }
  for (const pattern of oldIgnores) {
    if (pattern.startsWith("!") && !newIgnores.has(pattern)) add(["ignore", pattern, "removed"]);
  }
  return output;
}

function describeScope(scope: [] | Scope): string {
  return scope.length === 0
    ? ""
    : ` for files ${JSON.stringify(scope[0])} excluding ${JSON.stringify(scope[1])}`;
}

export function describe(change: Change): string {
  switch (change[0]) {
    case "rule":
      return `rules[${JSON.stringify(change[1])}] changed from error to ${change[2]}`;
    case "override":
      return `overrides sets ${JSON.stringify(change[1])} to ${change[2]} for files ${JSON.stringify(change[3])} excluding ${JSON.stringify(change[4])}`;
    case "ignore":
      return `ignorePatterns ${change[2] ?? "added"} ${JSON.stringify(change[1])}`;
    case "options": {
      const [, rule, , , ...scope] = change;
      return `rule options changed for ${JSON.stringify(rule)}${describeScope(scope)}`;
    }
    case "plugin": {
      const [, plugin, ...scope] = change;
      return `plugins no longer enables ${JSON.stringify(plugin)}${describeScope(scope)}`;
    }
    case "protected":
      return `no-policy-suppression removed ${JSON.stringify(change[1])} from its protected rules${describeScope(change.length === 2 ? [] : [change[2], change[3]])}`;
  }
}
