import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { shellQuote, ToolError } from "../shared/index.ts";
import { adapt, addPolicy, configured, pattern } from "./guard/configured.ts";
import { createCoreSensitivityPolicy } from "./guard/index.ts";
import { explicitKey, validKey } from "./layout.ts";
import type { StoreConfig, QuotaConfig, ResolverConfig, SensitivityConfig } from "./types.ts";

type Fields = Record<string, unknown>;
// A leaf pairs its check with the admissible values that diagnostics name.
type Check = [test: (value: unknown) => boolean, expected: string];
type Schema = { [key: string]: Schema | Check };
const MAX_FILE_BYTES = 1048576;
const isPositive = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isText = (v: unknown): v is string => typeof v === "string" && v !== "" && !v.includes("\0");
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const positive: Check = [isPositive, "a positive integer"];
const bytes: Check = [
  (v) => v === null || v === 0 || isPositive(v),
  "null, 0 or a positive integer",
];
const list: Check = [isList, "an array of non-empty strings"];
const boolean: Check = [(v) => typeof v === "boolean", "true or false"];
function names(test: (name: string) => boolean, expected: string): Check {
  return [(v) => isList(v) && v.every(test), expected];
}
const repoLimits: Schema = {
  repoLowBytes: bytes,
  repoSoftBytes: bytes,
  repoHighBytes: bytes,
  repoPinnedWarnBytes: bytes,
  maxRunBytes: positive,
  maxRunCeilingBytes: positive,
};
const sensitivity: Schema = {
  blockedHostnames: names(
    (name) =>
      name.length <= 254 &&
      name
        .replace(/\.$/u, "")
        .split(".")
        .every((label) => /^[a-z0-9_-]{1,63}$/iu.test(label)),
    "an array of hostnames whose labels match [a-z0-9_-]",
  ),
  blockedDatabaseNames: names(
    (name) => Buffer.byteLength(name) <= 4094 && /^[a-zA-Z0-9_$\u0080-\u{10ffff}-]+$/u.test(name),
    "an array of database names matching [a-zA-Z0-9_$-] or non-ASCII letters",
  ),
  blockedPathGlobs: list,
  blockedContentPatterns: names((source) => {
    try {
      pattern(source);
      return true;
    } catch {
      return false;
    }
  }, "an array of valid regular expression sources"),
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
    mode: [(v) => v === "offline" || v === "command", '"offline" or "command"'],
    command: [
      (v) =>
        v === null ||
        (Array.isArray(v) && v.every((a) => typeof a === "string" && !a.includes("\0"))),
      "null or an argv array of strings",
    ],
    timeoutMs: positive,
    batchSize: positive,
  },
  sensitivity,
};
const repos: Schema = {};
const defaultHost: Check = [
  (v) => typeof v === "string" && !v.includes("/") && validKey(v.toLowerCase() + "/repo"),
  "a hostname whose labels match [a-z0-9._-]",
];
const hostLimits: Schema = {
  ...repoLimits,
  strategy: [(v) => v === "host-derived" || v === "explicit", '"host-derived" or "explicit"'],
  hostLowBytes: bytes,
  hostSoftBytes: bytes,
  hostHighBytes: bytes,
  diskHeadroomBytes: bytes,
};
const actorEnv: Schema = { agentRunId: list, sessionId: list };
// Files must name an absolute root so every worktree shares one store.
const schema: Schema = {
  ...repoSchema,
  schemaVersion: [(v) => v === 1, "1"],
  root: [(v) => v === null || (isText(v) && isAbsolute(v)), "null or an absolute path"],
  defaultHost,
  quotas: hostLimits,
  actorEnv,
  verifyOnReuse: boolean,
  quarantineRefusals: boolean,
  pendingMarkerThreshold: [(v) => isPositive(v) && Number(v) <= 4096, "an integer from 1 to 4096"],
  ephemeralRoot: [
    (v) => isText(v) && !isAbsolute(v) && !v.split("/").includes(".."),
    "a relative path without .. segments",
  ],
  repos,
};
const optionSchema: Schema = {
  ...schema,
  root: [(v) => v === null || isText(v), "null or a path"],
};

const OPTIONS = "options";
function where(file: string) {
  return file === OPTIONS ? "createEvidenceStore(options)" : shellQuote(file);
}

function fail(file: string, key: string | undefined, problem: string, action: string): never {
  throw new ToolError(
    "EVIDENCE_CONFIG",
    JSON.stringify(file) + (key === undefined ? "" : " at " + JSON.stringify(key)) + ": " + problem,
    action,
  );
}

function invalid(file: string, key: string, expected: string): never {
  fail(
    file,
    key,
    "expected " + expected + ".",
    "Set " + JSON.stringify(key) + " to " + expected + " in " + where(file) + ".",
  );
}

function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Keys are stored canonical; sources remember the spelling each file used.
type Sources = Map<string, { file: string; path: string }>;
type Origin = { file: string; sources: Sources; host: string };

function repoKey(origin: Origin, shown: string, name: string): string {
  try {
    return explicitKey(name, origin.host);
  } catch {
    fail(
      origin.file,
      shown,
      "invalid repository key.",
      "Rename " +
        JSON.stringify(shown) +
        " in " +
        where(origin.file) +
        " to <host>/<path>, owner/repo or local-<sha12> with segments matching [a-z0-9._-].",
    );
  }
}

function merge(
  target: Fields,
  input: Fields,
  shape: Schema,
  origin: Origin,
  prefix: string,
  written: string,
) {
  for (const [name, value] of Object.entries(input)) {
    if (origin.file === OPTIONS && value === undefined) continue;
    const shown = written + name;
    const key = shape === repos ? repoKey(origin, shown, name) : name;
    const rule =
      shape === repos ? repoSchema : Object.hasOwn(shape, name) ? shape[name] : undefined;
    if (rule === undefined)
      fail(
        origin.file,
        shown,
        "unknown setting.",
        "Rename " +
          JSON.stringify(shown) +
          " in " +
          where(origin.file) +
          " to one of: " +
          Object.keys(shape).join(", ") +
          ".",
      );
    const path = prefix + key;
    origin.sources.set(path, { file: origin.file, path: shown });
    const previous = target[key];
    if (Array.isArray(rule)) {
      if (!rule[0](value)) invalid(origin.file, shown, rule[1]);
      target[key] =
        shape === sensitivity && isList(value)
          ? [...new Set([...(isList(previous) ? previous : []), ...value])]
          : value;
    } else {
      if (!object(value)) invalid(origin.file, shown, "an object");
      const nested = object(previous) ? previous : {};
      merge(nested, value, rule, origin, path + ".", shown + ".");
      target[key] = nested;
    }
  }
}

const READ_FILE = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
const READ_DIR = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

function linked(path: string) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

// Move an entry aside for review: a next action never adopts content that a
// check refused.
function aside(path: string, suffix: string) {
  return (
    "mv -- " +
    shellQuote(path) +
    " " +
    shellQuote(path + suffix) +
    ", then review it and copy only the settings you trust into a file you own."
  );
}

// Open without following links and check the open descriptor, so a swapped
// path cannot pass. Returns undefined for a missing path. `link` builds the
// next action for a symbolic link.
function openChecked(path: string, directory: boolean, link: () => string): number | undefined {
  const q = shellQuote(path);
  let fd: number;
  try {
    fd = openSync(path, directory ? READ_DIR : READ_FILE);
  } catch (error) {
    const code = object(error) ? String(error.code) : "";
    if (code === "ENOENT") return undefined;
    // Linux reports ENOTDIR for a link opened with O_DIRECTORY | O_NOFOLLOW.
    if (code === "ELOOP" || (code === "ENOTDIR" && linked(path)))
      fail(path, undefined, "is a symbolic link.", link());
    if (code === "EACCES")
      fail(path, undefined, "is not readable.", "chmod u+r" + (directory ? "x" : "") + " -- " + q);
    if (code === "ENOTDIR")
      fail(
        path,
        undefined,
        "is not a directory.",
        "mv -- " + q + " " + shellQuote(path + ".off") + " && mkdir -m 700 -- " + q,
      );
    fail(
      path,
      undefined,
      "cannot be opened (" + code + ").",
      "Fix the " + code + " error on " + q + ", then retry.",
    );
  }
  try {
    const info = fstatSync(fd);
    if (!directory && !info.isFile())
      fail(
        path,
        undefined,
        "is not a regular file.",
        "Replace " + q + " with a regular JSON file.",
      );
    if (info.uid !== process.getuid?.())
      fail(
        path,
        undefined,
        "is owned by another user.",
        directory
          ? "Review the files in " +
              q +
              ", copy only the settings you trust into a config file in a directory you own, and set AGENT_EVIDENCE_CONFIG to that file."
          : aside(path, ".foreign"),
      );
    // Without search permission every entry would fail to open; name the directory.
    if (directory && (info.mode & 0o100) === 0)
      fail(path, undefined, "is not searchable.", "chmod u+x -- " + q);
    if ((info.mode & 0o022) !== 0)
      fail(path, undefined, "is writable by group or others.", "chmod go-w -- " + q);
    if (!directory && info.size > MAX_FILE_BYTES)
      fail(
        path,
        undefined,
        "is larger than 1 MiB.",
        "Shrink " + q + " below 1 MiB or split it into config.d fragments.",
      );
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

// Name V8's error location without echoing file content.
function syntax(error: unknown, raw: string): [reason: string, at: string] {
  const message = error instanceof Error ? error.message : "";
  const located = /^(.{1,200}?)(?: in JSON)? at position (\d+)(?: \(line \d+ column \d+\))?$/u.exec(
    message,
  );
  const position = located
    ? Number(located[2])
    : message === "Unexpected end of JSON input"
      ? raw.length
      : -1;
  if (position < 0) return [/^Unexpected token '.'/u.exec(message)?.[0] ?? "invalid syntax", ""];
  const start = position === 0 ? 0 : raw.lastIndexOf("\n", position - 1) + 1;
  const line = raw.slice(0, start).split("\n").length;
  return [
    located?.[1] ?? "Unexpected end of input",
    " at line " + line + ", column " + (position - start + 1),
  ];
}

function read(file: string, fd: number): Fields {
  let raw: string;
  try {
    raw = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  // Some editors save a UTF-8 byte order mark, which JSON.parse refuses.
  if (raw.startsWith("\uFEFF")) raw = raw.slice(1);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    const [reason, at] = syntax(error, raw);
    fail(
      file,
      undefined,
      "invalid JSON" + at + " (" + reason + ").",
      "Fix the JSON syntax" + at + " in " + shellQuote(file) + ".",
    );
  }
  if (!object(value))
    fail(
      file,
      undefined,
      "is not a JSON object.",
      "Make " + shellQuote(file) + ' a JSON object such as {"schemaVersion":1}.',
    );
  if (value.schemaVersion !== 1) invalid(file, "schemaVersion", "1");
  return value;
}

function missingExplicit(file: string, fallback: string): never {
  fail(
    file,
    undefined,
    "AGENT_EVIDENCE_CONFIG names a missing file.",
    "Set AGENT_EVIDENCE_CONFIG to your existing config file instead of " +
      shellQuote(file) +
      "; list candidates with ls -la -- " +
      shellQuote(dirname(file)) +
      ". To use the default path " +
      shellQuote(fallback) +
      ", unset AGENT_EVIDENCE_CONFIG.",
  );
}

// Read the base file and config.d fragments in merge order.
function load(base: string, explicit: boolean, fallback: string): [string, Fields][] {
  const parent = dirname(base);
  const real = (path: string) => '"$(realpath -- ' + shellQuote(path) + ')"';
  const folder = openChecked(
    parent,
    true,
    () =>
      "Read the link target instead: export AGENT_EVIDENCE_CONFIG=" +
      real(parent) +
      "/" +
      shellQuote(basename(base)),
  );
  if (folder === undefined) return explicit ? missingExplicit(base, fallback) : [];
  closeSync(folder);
  const files: [string, Fields][] = [];
  const fd = openChecked(
    base,
    false,
    () =>
      "Read the link target instead; config.d is then read next to it: export AGENT_EVIDENCE_CONFIG=" +
      real(base),
  );
  if (fd !== undefined) files.push([base, read(base, fd)]);
  else if (explicit) missingExplicit(base, fallback);
  const dir = join(parent, "config.d");
  const handle = openChecked(dir, true, () => {
    const copy = shellQuote(dir + ".tmp");
    return (
      "Check with ls -la -- " +
      real(dir) +
      "/ that you own every fragment, then copy them into a directory you own: mkdir -m 700 -- " +
      copy +
      ' && cp -R -- "$(realpath -- ' +
      shellQuote(dir) +
      ')/." ' +
      copy +
      " && rm -- " +
      shellQuote(dir) +
      " && mv -- " +
      copy +
      " " +
      shellQuote(dir)
    );
  });
  if (handle === undefined) return files;
  closeSync(handle);
  const entries = readdirSync(dir)
    .filter((name) => !name.startsWith(".") && name.endsWith(".json"))
    .sort();
  for (const name of entries) {
    const file = join(dir, name);
    // A fragment removed after the listing was removed by its owner.
    const fragment = openChecked(file, false, () => aside(file, ".link"));
    if (fragment !== undefined) files.push([file, read(file, fragment)]);
  }
  return files;
}

function validate(
  q: Partial<QuotaConfig>,
  resolver: Partial<ResolverConfig>,
  sources: Sources,
  prefix: string,
) {
  function conflict(section: string, keys: string[], problem: string, fix: string): never {
    for (const scope of [prefix, ""]) {
      for (const key of keys) {
        const source = sources.get(scope + section + "." + key);
        if (source !== undefined)
          fail(source.file, source.path, problem, "In " + where(source.file) + ", " + fix);
      }
    }
    fail(OPTIONS, section, problem, "In " + where(OPTIONS) + ", " + fix);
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
      if (q[key] == null)
        conflict(
          "quotas",
          [key, "strategy"],
          "explicit quotas need " + key + ".",
          "set quotas." + key + ' or set quotas.strategy to "host-derived".',
        );
  }
  if ((q.maxRunBytes ?? 134217728) > (q.maxRunCeilingBytes ?? 1073741824))
    conflict(
      "quotas",
      ["maxRunBytes", "maxRunCeilingBytes"],
      "maxRunBytes exceeds maxRunCeilingBytes.",
      "set quotas.maxRunBytes <= quotas.maxRunCeilingBytes.",
    );
  for (const scope of ["host", "repo"] as const) {
    const high = q[`${scope}HighBytes`];
    const low = q[`${scope}LowBytes`] ?? (high == null ? 0 : Math.round(high * 0.6));
    const soft = q[`${scope}SoftBytes`] ?? (high == null ? Infinity : Math.round(high * 0.8));
    if (low > soft || (high != null && soft > high))
      conflict(
        "quotas",
        [scope + "LowBytes", scope + "SoftBytes", scope + "HighBytes"],
        scope + " watermarks are out of order.",
        "set quotas." + scope + "LowBytes <= " + scope + "SoftBytes <= " + scope + "HighBytes.",
      );
  }
  if (resolver.mode === "command" && (resolver.command?.[0]?.trim() ?? "") === "")
    conflict(
      "changeRequestResolver",
      ["command", "mode"],
      "command mode needs an executable.",
      "set changeRequestResolver.command to an argv array that starts with an executable.",
    );
}

function nonempty(value: string | undefined) {
  return value === "" ? undefined : value;
}

export function loadEvidenceConfig(options: StoreConfig = {}): StoreConfig {
  const explicit = nonempty(process.env.AGENT_EVIDENCE_CONFIG);
  const fallback = resolve(
    nonempty(process.env.XDG_CONFIG_HOME) ?? join(homedir(), ".config"),
    "agent-evidence/config.json",
  );
  const base = explicit === undefined ? fallback : resolve(explicit);
  const { policy, sensitivityPolicy, changeRequestResolver } = options;
  const fields = Object.assign({}, options) as Fields;
  delete fields.policy;
  delete fields.sensitivityPolicy;
  if (typeof changeRequestResolver === "function") delete fields.changeRequestResolver;
  const inputs = load(base, explicit !== undefined, fallback);
  inputs.push([OPTIONS, fields]);
  // Repo keys expand shorthand with the final defaultHost, as openRepo does.
  let host = "github.com";
  for (const [file, input] of inputs) {
    const value = input.defaultHost;
    if (value === undefined) continue;
    if (typeof value !== "string" || !defaultHost[0](value))
      invalid(file, "defaultHost", defaultHost[1]);
    host = value;
  }
  const sources: Sources = new Map();
  const result: Fields = {};
  for (const [file, input] of inputs)
    merge(result, input, file === OPTIONS ? optionSchema : schema, { file, sources, host }, "", "");
  if (typeof changeRequestResolver === "function")
    result.changeRequestResolver = changeRequestResolver;
  const root = process.env.AGENT_EVIDENCE_ROOT;
  if (root !== undefined) result.root = root;
  const shared = result.sensitivity as Partial<SensitivityConfig> | undefined;
  const core = addPolicy(
    addPolicy(adapt(createCoreSensitivityPolicy()), policy),
    sensitivityPolicy,
  );
  result.policy = shared ? addPolicy(core, configured(shared)) : core;
  // scriptc copies an object on a typed assignment, so write only through
  // result above and read only through config below.
  const config = result as StoreConfig;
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
  return config;
}
