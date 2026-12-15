import { protectedRules } from "../policy.ts";
import { policyRule } from "../suppression.ts";
import { object, ruleId, type Config, type Override, type Rules, type Severity } from "./config.ts";

function policy(rules: Rules): Set<string> {
  const options = rules.get(policyRule)?.options;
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
  | ["ignore", pattern: string]
  | ["protected", rule: string, ...scope: [] | Scope];

function scope({ files, excludeFiles }: Override): Scope {
  return [files, excludeFiles];
}

function scopedRules(config: Config): Map<string, Override> {
  const scopes = new Map<string, Override>();
  for (const entry of config.overrides) {
    const key = JSON.stringify(scope(entry));
    const previous = scopes.get(key);
    scopes.set(key, { ...entry, rules: new Map([...(previous?.rules ?? []), ...entry.rules]) });
  }
  return scopes;
}

function disables(config: Config, protectedIds: Set<string>): Map<string, Change> {
  const result = new Map<string, Change>();
  for (const entry of config.overrides) {
    for (const [rule, { severity }] of entry.rules) {
      if (severity !== "off" || !protectedIds.has(rule)) continue;
      const change: Change = ["override", rule, "off", ...scope(entry)];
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
  const output = new Map<string, Change>();
  const add = (change: Change) => output.set(JSON.stringify(change), change);
  for (const rule of policy(base.rules)) {
    if (!newPolicy.has(rule)) add(["protected", rule]);
  }
  for (const rule of ids) {
    const old = base.rules.get(rule)?.severity;
    const current = head.rules.get(rule)?.severity ?? "unset";
    if (old === "error" && current !== "error") add(["rule", rule, current]);
  }

  const oldDisables = disables(base, ids);
  for (const [key, change] of disables(head, ids)) {
    if (!oldDisables.has(key)) add(change);
  }

  for (const [key, entry] of scopes) {
    const old = before.get(key)?.rules ?? new Map<string, never>();
    const current = after.get(key)?.rules ?? new Map<string, never>();
    for (const rule of ids) {
      const baseSeverity = old.get(rule)?.severity ?? base.rules.get(rule)?.severity;
      const headSeverity = current.get(rule)?.severity ?? head.rules.get(rule)?.severity ?? "unset";
      if (baseSeverity !== "error" || headSeverity === "error") continue;
      // The root change already accounts for scopes that inherit it on both sides.
      if (!old.has(rule) && !current.has(rule)) continue;
      add(["override", rule, headSeverity, ...scope(entry)]);
    }

    if (!old.has(policyRule) && !current.has(policyRule)) continue;
    const oldScopedPolicy = old.has(policyRule) ? policy(old) : policy(base.rules);
    const newScopedPolicy = current.has(policyRule) ? policy(current) : newPolicy;
    for (const rule of oldScopedPolicy) {
      if (!newScopedPolicy.has(rule)) add(["protected", rule, ...scope(entry)]);
    }
  }

  const oldIgnores = new Set(base.ignorePatterns);
  for (const pattern of head.ignorePatterns) {
    if (!oldIgnores.has(pattern)) add(["ignore", pattern]);
  }
  return output;
}

export function describe(change: Change): string {
  switch (change[0]) {
    case "rule":
      return `rules[${JSON.stringify(change[1])}] changed from error to ${change[2]}`;
    case "override":
      return `overrides sets ${JSON.stringify(change[1])} to ${change[2]} for files ${JSON.stringify(change[3])} excluding ${JSON.stringify(change[4])}`;
    case "ignore":
      return `ignorePatterns added ${JSON.stringify(change[1])}`;
    case "protected":
      return `no-policy-suppression removed ${JSON.stringify(change[1])} from its protected rules${change.length === 2 ? "" : ` for files ${JSON.stringify(change[2])} excluding ${JSON.stringify(change[3])}`}`;
  }
}
