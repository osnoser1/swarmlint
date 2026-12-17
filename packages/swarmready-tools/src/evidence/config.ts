import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { shellQuote, ToolError } from "../shared/index.ts";
import { adapt, addPolicy, configured, pattern } from "./guard/configured.ts";
import { createCoreSensitivityPolicy } from "./guard/index.ts";
import { validKey } from "./layout.ts";
import type { StoreConfig, QuotaConfig, ResolverConfig } from "./types.ts";

type Fields = Record<string, unknown>;
type Schema = { [key: string]: Schema | ((value: unknown) => boolean) };
const positive = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const bytes = (v: unknown) => v === null || v === 0 || positive(v);
const string = (v: unknown) => typeof v === "string" && !v.includes("\0");
const text = (v: unknown) => string(v) && v !== "";
const list = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);
const boolean = (v: unknown) => typeof v === "boolean";
const repoLimits = {
  repoLowBytes: bytes,
  repoSoftBytes: bytes,
  repoHighBytes: bytes,
  repoPinnedWarnBytes: bytes,
  maxRunBytes: positive,
  maxRunCeilingBytes: positive,
};
const repoSchema: Schema = {
  quotas: repoLimits,
  retention: {
    mergedDays: positive,
    closedDays: positive,
    openInactiveDays: positive,
    unlinkedDays: positive,
    minWorktreeGoneDays: positive,
    incomingStaleMinutes: positive,
    quarantineHours: positive,
    defaultPinDays: positive,
    receiptDays: positive,
  },
  changeRequestResolver: {
    mode: (v) => v === "offline" || v === "command",
    command: (v) => v === null || (Array.isArray(v) && v.every(string)),
    timeoutMs: positive,
    batchSize: positive,
  },
  sensitivity: {
    blockedHostnames: (v) =>
      list(v) &&
      Array.isArray(v) &&
      v.every(
        (name: string) =>
          name.length <= 254 &&
          name
            .replace(/\.$/u, "")
            .split(".")
            .every((label) => /^[a-z0-9_-]{1,63}$/iu.test(label)),
      ),
    blockedDatabaseNames: (v) =>
      list(v) &&
      Array.isArray(v) &&
      v.every(
        (name: string) =>
          Buffer.byteLength(name) <= 4094 && /^[a-zA-Z0-9_$\u0080-\u{10ffff}-]+$/u.test(name),
      ),
    blockedPathGlobs: list,
    blockedContentPatterns: (v) => {
      if (!Array.isArray(v) || !list(v)) return false;
      try {
        for (const source of v) pattern(source);
        return true;
      } catch {
        return false;
      }
    },
  },
};
const repos: Schema = {};
const schema: Schema = {
  ...repoSchema,
  schemaVersion: (v) => v === 1,
  root: (v) => v === null || text(v),
  defaultHost: (v) =>
    typeof v === "string" && !v.includes("/") && validKey(v.toLowerCase() + "/repo"),
  quotas: {
    ...repoLimits,
    strategy: (v) => v === "host-derived" || v === "explicit",
    hostLowBytes: bytes,
    hostSoftBytes: bytes,
    hostHighBytes: bytes,
    diskHeadroomBytes: bytes,
  },
  actorEnv: { agentRunId: list, sessionId: list },
  verifyOnReuse: boolean,
  quarantineRefusals: boolean,
  pendingMarkerThreshold: (v) => positive(v) && Number(v) <= 4096,
  ephemeralRoot: (v) =>
    typeof v === "string" && text(v) && !isAbsolute(v) && !v.split("/").includes(".."),
  repos,
};

function invalid(file: string, key: string, reason: string): never {
  throw new ToolError(
    "EVIDENCE_CONFIG",
    JSON.stringify(file) + " at " + JSON.stringify(key) + ": " + reason,
    file === "options"
      ? "Correct " + key + " in createEvidenceStore(options)."
      : "Edit " + key + " with vi -- " + shellQuote(file),
  );
}

function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Sources = Map<string, string>;

function merge(
  target: Fields,
  input: Fields,
  shape: Schema,
  file: string,
  sources: Sources,
  prefix: string,
) {
  for (const [key, value] of Object.entries(input)) {
    if (file === "options" && value === undefined) continue;
    const path = prefix + key;
    const rule =
      shape === repos
        ? validKey(key)
          ? repoSchema
          : undefined
        : Object.hasOwn(shape, key)
          ? shape[key]
          : undefined;
    if (!rule) invalid(file, path, "Unknown setting or invalid repository key.");
    sources.set(path, file);
    const previous = target[key];
    if (typeof rule === "function") {
      if (!rule(value)) invalid(file, path, "Invalid value for this setting.");
      target[key] =
        shape === repoSchema.sensitivity && list(value)
          ? [...new Set([...(list(previous) ? previous : []), ...value])]
          : value;
    } else {
      if (!object(value)) invalid(file, path, "Expected an object.");
      const nested = object(previous) ? previous : {};
      merge(nested, value, rule, file, sources, path + ".");
      target[key] = nested;
    }
  }
}

function missing(error: unknown) {
  return object(error) && error.code === "ENOENT";
}

function read(file: string, optional: boolean): Fields | undefined {
  let raw: string;
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0)
        throw new ToolError(
          "EVIDENCE_CONFIG",
          JSON.stringify(file) +
            " at $: expected a user-owned regular file without group or other write access.",
          "Check ownership and run chmod go-w -- " + shellQuote(file),
        );
      raw = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (optional && missing(error)) return undefined;
    if (error instanceof ToolError) throw error;
    invalid(file, "$", "Cannot read configuration file.");
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    invalid(file, "$", "Expected valid JSON.");
  }
  if (!object(value)) invalid(file, "$", "Expected a JSON object.");
  if (value.schemaVersion !== 1) invalid(file, "schemaVersion", "Expected version 1.");
  return value;
}

function fragments(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch (error) {
    if (missing(error)) return [];
    invalid(dir, "$", "Cannot list configuration fragments.");
  }
}

function validate(
  q: Partial<QuotaConfig>,
  resolver: Partial<ResolverConfig>,
  sources: Sources,
  prefix: string,
) {
  function fail(section: string, keys: string[], reason: string): never {
    for (const scope of [prefix, ""]) {
      for (const key of keys) {
        const path = scope + section + "." + key;
        const file = sources.get(path);
        if (file !== undefined) invalid(file, path, reason);
      }
    }
    invalid("options", section, reason);
  }
  if (q.strategy === "explicit") {
    for (const key of [
      "hostLowBytes",
      "hostSoftBytes",
      "hostHighBytes",
      "repoLowBytes",
      "repoSoftBytes",
      "repoHighBytes",
      "repoPinnedWarnBytes",
      "diskHeadroomBytes",
    ] as const)
      if (q[key] == null) fail("quotas", [key, "strategy"], "Set " + key + " for explicit quotas.");
  }
  if ((q.maxRunBytes ?? 134217728) > (q.maxRunCeilingBytes ?? 1073741824))
    fail(
      "quotas",
      ["maxRunBytes", "maxRunCeilingBytes"],
      "Keep maxRunBytes within maxRunCeilingBytes.",
    );
  for (const scope of ["host", "repo"] as const) {
    const high = q[`${scope}HighBytes`];
    const low = q[`${scope}LowBytes`] ?? (high == null ? 0 : Math.round(high * 0.6));
    const soft = q[`${scope}SoftBytes`] ?? (high == null ? Infinity : Math.round(high * 0.8));
    if (low > soft || (high != null && soft > high))
      fail(
        "quotas",
        [scope + "LowBytes", scope + "SoftBytes", scope + "HighBytes"],
        "Set low <= soft <= high.",
      );
  }
  if (resolver.mode === "command" && (resolver.command?.[0]?.trim() ?? "") === "")
    fail(
      "changeRequestResolver",
      ["command", "mode"],
      "Provide command argv with an executable first.",
    );
}

function nonempty(value: string | undefined) {
  return value === "" ? undefined : value;
}
export function loadEvidenceConfig(options: StoreConfig = {}): StoreConfig {
  const base = resolve(
    nonempty(process.env.AGENT_EVIDENCE_CONFIG) ??
      join(
        nonempty(process.env.XDG_CONFIG_HOME) ?? join(homedir(), ".config"),
        "agent-evidence/config.json",
      ),
  );
  const dir = join(dirname(base), "config.d");
  const sources: Sources = new Map();
  const result: Fields = {};
  const first = read(base, true);
  if (first) merge(result, first, schema, base, sources, "");
  for (const name of fragments(dir)) {
    const file = join(dir, name);
    merge(result, read(file, false) ?? {}, schema, file, sources, "");
  }
  const { policy, sensitivityPolicy, changeRequestResolver } = options;
  const fields: Fields = Object.assign({} as Fields, options);
  delete fields.policy;
  delete fields.sensitivityPolicy;
  delete fields.changeRequestResolver;
  merge(result, fields, schema, "options", sources, "");
  const config: StoreConfig = result;
  if (typeof changeRequestResolver === "function")
    result.changeRequestResolver = changeRequestResolver;
  else if (changeRequestResolver !== undefined)
    merge(result, { changeRequestResolver }, schema, "options", sources, "");
  const resolver =
    typeof config.changeRequestResolver === "function" ? {} : (config.changeRequestResolver ?? {});
  validate(config.quotas ?? {}, resolver, sources, "");
  for (const [key, local] of Object.entries(config.repos ?? {})) {
    validate(
      Object.assign({}, config.quotas, local.quotas),
      Object.assign({}, resolver, local.changeRequestResolver),
      sources,
      "repos." + key + ".",
    );
  }
  const root = process.env.AGENT_EVIDENCE_ROOT;
  if (root !== undefined) result.root = root;
  const core = addPolicy(
    addPolicy(adapt(createCoreSensitivityPolicy()), policy),
    sensitivityPolicy,
  );
  result.policy = config.sensitivity ? addPolicy(core, configured(config.sensitivity)) : core;
  return config;
}
