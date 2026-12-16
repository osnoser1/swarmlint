import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";

import { stripPackageManifest } from "./package-assets.ts";
import type { PackageName } from "./release-fragment-parser.ts";

class MissingYamlError extends Error {
  constructor() {
    super(
      "pnpm-lock.yaml: install dependencies with pnpm install --frozen-lockfile before inspecting the lockfile.",
    );
  }
}

const tooling = new Set(["fast-check", "oxfmt", "oxlint", "yaml", "@oxlint/plugins"]);
const toolingScripts = new Set([
  "changes:add",
  "check",
  "format",
  "format:check",
  "gates",
  "lint",
  "overlap",
  "research:gap",
  "research:inventory",
  "research:measure",
  "test",
  "test:pack",
]);

function mapping(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Expected a mapping.");
  return value as Record<string, unknown>;
}

function omit(value: unknown, names: Set<string>) {
  return Object.fromEntries(Object.entries(mapping(value)).filter(([name]) => !names.has(name)));
}

function isPinnedVersion(value: unknown): boolean {
  return typeof value === "string" && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(value);
}

function omitPinned(value: unknown, locked: boolean, eligible: (name: string) => boolean) {
  return Object.fromEntries(
    Object.entries(mapping(value)).filter(([name, entry]) => {
      if (!eligible(name)) return true;
      if (!locked) return !isPinnedVersion(entry);
      const { specifier, version, ...extra } = mapping(entry);
      return !isPinnedVersion(specifier) || version !== specifier || Object.keys(extra).length > 0;
    }),
  );
}

function projectManifest(content: string) {
  const pkg = mapping(JSON.parse(content));
  return {
    ...pkg,
    scripts: omit(pkg["scripts"] ?? {}, toolingScripts),
    devDependencies: omitPinned(pkg["devDependencies"] ?? {}, false, (name) => tooling.has(name)),
  };
}

function strippedDevDependencies(): boolean {
  return !Object.hasOwn(stripPackageManifest({ devDependencies: {} }), "devDependencies");
}

function projectPackageManifest(content: string) {
  const pkg = mapping(JSON.parse(content));
  if (!strippedDevDependencies()) return pkg;
  return { ...pkg, devDependencies: omitPinned(pkg["devDependencies"] ?? {}, false, () => true) };
}

function resolvedKeys(value: unknown, importer: boolean): string[] {
  return Object.entries(mapping(value)).map(([name, entry]) => {
    const version = importer ? mapping(entry)["version"] : entry;
    if (typeof version !== "string") throw new Error("Expected a resolved version.");
    return `${name}@${version}`;
  });
}

function projectLockDocument(lock: Record<string, unknown>, packageName: PackageName) {
  const importers = mapping(lock["importers"]);
  const rootImporter = mapping(importers["."]);
  // Keep the separate pnpm bootstrap document and unfamiliar lock formats intact.
  if (
    lock["lockfileVersion"] !== "9.0" ||
    Object.hasOwn(rootImporter, "packageManagerDependencies")
  )
    return lock;

  const importerPath = `packages/${packageName}`;
  const packageImporter = importers[importerPath];
  const projectedImporters = {
    ".": {
      ...rootImporter,
      devDependencies: omitPinned(rootImporter["devDependencies"] ?? {}, true, (name) =>
        tooling.has(name),
      ),
    },
  } as Record<string, unknown>;
  if (packageImporter !== undefined) {
    const entry = mapping(packageImporter);
    projectedImporters[importerPath] =
      packageName === "swarmready" && strippedDevDependencies()
        ? {
            ...entry,
            devDependencies: omitPinned(entry["devDependencies"] ?? {}, true, () => true),
          }
        : entry;
  }
  const snapshots = mapping(lock["snapshots"] ?? {});
  const packages = mapping(lock["packages"] ?? {});
  const pending = Object.values(projectedImporters).flatMap((importer) =>
    dependencyKeys(mapping(importer), true),
  );
  const used: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  while (pending.length > 0) {
    const key = pending.pop();
    if (key === undefined || Object.hasOwn(used, key)) continue;
    // Retain the whole lock on peers, aliases, links or other resolutions we cannot trace.
    if (key.includes("(") || !Object.hasOwn(packages, key) || !Object.hasOwn(snapshots, key))
      return lock;
    const snapshot = mapping(snapshots[key]);
    used[key] = snapshot;
    pending.push(...dependencyKeys(snapshot, false));
  }
  return {
    ...lock,
    importers: projectedImporters,
    packages: Object.fromEntries(Object.keys(used).map((key) => [key, packages[key]])),
    snapshots: used,
  };
}

function dependencyKeys(entry: Record<string, unknown>, importer: boolean): string[] {
  const groups = importer
    ? ["dependencies", "optionalDependencies", "devDependencies"]
    : ["dependencies", "optionalDependencies"];
  return groups.flatMap((group) => resolvedKeys(entry[group] ?? {}, importer));
}

function parseLock(content: string) {
  const require = createRequire(import.meta.url);
  let yaml: typeof import("yaml");
  try {
    yaml = require("yaml") as typeof import("yaml");
  } catch {
    throw new MissingYamlError();
  }
  const documents = yaml.parseAllDocuments(content);
  if (
    documents.length === 0 ||
    documents.some((document) => document.errors.length + document.warnings.length > 0)
  )
    throw new Error("Expected a valid lockfile.");
  return documents.map((document) => mapping(document.toJS()));
}

export function buildInputChecker(readPair: (file: string) => [string, string] | undefined) {
  // Each checker compares one base commit with the working tree.
  const comparisons = new Map<string, (name: PackageName) => boolean>();
  return (name: PackageName, file: string): boolean => {
    try {
      let compare = comparisons.get(file);
      if (compare === undefined) {
        compare = compareInput(file, readPair(file));
        comparisons.set(file, compare);
      }
      return compare(name);
    } catch (error) {
      if (error instanceof MissingYamlError) throw error;
      return true;
    }
  };
}

function compareInput(file: string, pair: [string, string] | undefined) {
  if (pair === undefined) return () => true;
  const [before, after] = pair;
  if (file === "pnpm-lock.yaml") {
    const base = parseLock(before);
    const current = parseLock(after);
    return (name: PackageName) =>
      !isDeepStrictEqual(
        base.map((document) => projectLockDocument(document, name)),
        current.map((document) => projectLockDocument(document, name)),
      );
  }
  const project = file === "package.json" ? projectManifest : projectPackageManifest;
  const changed = !isDeepStrictEqual(project(before), project(after));
  return () => changed;
}
