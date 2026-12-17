import type { Inspection, SensitivityConfig, SensitivityPolicy } from "../types.ts";
import { SANITIZE_OR_OMIT } from "./alternatives.ts";
import { createSensitivityPolicy, type ContentRule } from "./policy.ts";

export function pattern(source: string): RegExp {
  return new RegExp(Buffer.from(source).toString("latin1"), "i");
}

// Match either path segments or characters, backtracking only to the last star.
function wildcard(
  parts: string[],
  input: string[],
  star: string,
  match: (part: string, value: string) => boolean,
): boolean {
  let i = 0;
  let j = 0;
  let retry = -1;
  let start = 0;
  while (j < input.length) {
    const part = parts[i];
    if (part === star) {
      retry = ++i;
      start = j;
    } else if (part !== undefined && match(part, input[j] ?? "")) {
      i++;
      j++;
    } else if (retry >= 0) {
      i = retry;
      j = ++start;
    } else return false;
  }
  return parts.slice(i).every((p) => p === star);
}

function tokens(
  id: string,
  names: string[],
  expression: RegExp,
  normalize: (name: string) => string,
): ContentRule {
  const blocked = new Set(names.map(normalize));
  return {
    id,
    matches(window, offset, final) {
      expression.lastIndex = 0;
      for (let match = expression.exec(window); match; match = expression.exec(window)) {
        if (
          (offset === 0 || match.index > 0) &&
          (final || expression.lastIndex < window.length) &&
          blocked.has(normalize(match[0]))
        )
          return true;
      }
      return false;
    },
  };
}

export function adapt(guard: import("./policy.ts").SensitivityPolicy): SensitivityPolicy {
  return {
    inspectPath: (path) => guard.inspectPath(path),
    inspector(path) {
      const inspector = guard.inspector(path);
      return { update: (chunk) => inspector.update(chunk), finish: () => inspector.finish() };
    },
  };
}

function hasOverrideFlag(text: string): boolean {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Dash}/gu, "-")
    .includes("--allow-sensitive");
}

function formatConsumerRefusal(result: Inspection): Inspection {
  if (result?.ok !== false) return result;
  const text = typeof result.alternative === "string" ? result.alternative.trim() : "";
  const ruleId = result.ruleId;
  let alternative = "";
  if (text && !hasOverrideFlag(text)) {
    const prefix = SANITIZE_OR_OMIT + " ";
    // An already loaded config can pass through this wrapper again.
    alternative = text === SANITIZE_OR_OMIT || text.startsWith(prefix) ? text : prefix + text;
  }
  return {
    ok: false,
    version: result.version,
    file: result.file,
    ruleId: typeof ruleId === "string" && !hasOverrideFlag(ruleId) ? ruleId : "consumer",
    alternative,
  };
}

export function addPolicy(
  base: SensitivityPolicy,
  extra?: SensitivityPolicy,
  consumer = false,
): SensitivityPolicy {
  if (!extra) return base;
  const format = consumer ? formatConsumerRefusal : (decision: Inspection) => decision;
  return {
    inspectPath(path) {
      const result = base.inspectPath(path);
      return result?.ok === false ? result : format(extra.inspectPath(path));
    },
    inspectSourcePath(path) {
      const result = base.inspectSourcePath?.(path);
      return result?.ok === false ? result : format(extra.inspectSourcePath?.(path));
    },
    inspector(path) {
      const first = base.inspector(path);
      const second = extra.inspector(path);
      return {
        update(chunk) {
          const result = first.update(chunk);
          return result?.ok === false ? result : format(second.update(chunk));
        },
        finish() {
          const result = first.finish();
          return result?.ok === false ? result : format(second.finish());
        },
      };
    },
  };
}

export function configured(config: Partial<SensitivityConfig>): SensitivityPolicy {
  const contentRules: ContentRule[] = [];
  if (config.blockedHostnames)
    contentRules.push(
      tokens("config.hostname", config.blockedHostnames, /[a-z0-9._-]+/gi, (name) =>
        name.toLowerCase().replace(/\.$/u, ""),
      ),
    );
  if (config.blockedDatabaseNames)
    contentRules.push(
      tokens(
        "config.database",
        config.blockedDatabaseNames.map((name) => Buffer.from(name).toString("latin1")),
        /[a-zA-Z0-9_$\x80-\xff-]+/g,
        (name) => name,
      ),
    );
  for (const source of config.blockedContentPatterns ?? []) {
    const regex = pattern(source);
    contentRules.push({ id: "config.content", matches: (window) => regex.test(window) });
  }
  const pathRules = (config.blockedPathGlobs ?? []).map((glob) => {
    const parts = glob.toLowerCase().split("/");
    return {
      id: "config.path",
      matches: (path: string) =>
        wildcard(parts, path.toLowerCase().split("/"), "**", (part, value) =>
          wildcard(Array.from(part), Array.from(value), "*", (a, b) => a === "?" || a === b),
        ),
    };
  });
  return adapt(createSensitivityPolicy({ pathRules, contentRules }));
}
