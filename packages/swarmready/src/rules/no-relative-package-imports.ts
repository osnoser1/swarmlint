import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  globSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, matchesGlob, relative, resolve } from "node:path";

import { defineRule, type ESTree, type SourceCode } from "@oxlint/plugins";

import { member, property, reference, value } from "./test-determinism/ast.ts";

type Package = { directory: string; name: string | undefined };
const mockMethods = new Set(["mock", "doMock", "importActual", "importMock", "unmock", "doUnmock"]);
const relativePath = /^\.{1,2}(?:\/|$)/u;
const globMagic = /[*?[\]{}()]/u;

type Manifest = {
  name: string | undefined;
  workspaces: string[];
  workspaceRoot: boolean;
};

function pnpmPackages(source: string): string[] {
  const lines = source.split(/\r?\n/u);
  const header = lines.findIndex((line) => /^packages:\s*(?:#.*)?$/u.test(line));
  if (header === -1) return [];
  const patterns: string[] = [];
  for (const line of lines.slice(header + 1)) {
    if (/^\s*(?:#.*)?$/u.test(line)) continue;
    const item =
      /^\s*-\s+(?:'((?:[^']|'')*)'|"([^"\\]*)"|([^'"&*!>|[\]{][^#]*?))\s*(?:\s+#.*)?$/u.exec(line);
    if (item === null) break;
    const pattern = item[1]?.replaceAll("''", "'") ?? item[2] ?? item[3];
    if (pattern !== undefined) patterns.push(pattern);
  }
  return patterns;
}

function readManifestFile(file: string): string | undefined {
  try {
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return undefined;
    // The entry can change between lstat and open. Check the opened file before reading.
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function manifest(directory: string): Manifest | undefined {
  const source = readManifestFile(join(directory, "package.json"));
  if (source === undefined) return;
  try {
    const data: unknown = JSON.parse(source);
    if (typeof data !== "object" || data === null) return;
    const name =
      "name" in data && typeof data.name === "string" && data.name.trim() !== ""
        ? data.name
        : undefined;
    const declared = "workspaces" in data ? data.workspaces : undefined;
    const patterns: unknown =
      typeof declared === "object" && declared !== null && "packages" in declared
        ? declared.packages
        : declared;
    const workspaces = Array.isArray(patterns)
      ? patterns.filter((pattern): pattern is string => typeof pattern === "string")
      : [];
    const pnpmSource = readManifestFile(join(directory, "pnpm-workspace.yaml"));
    if (pnpmSource !== undefined) workspaces.push(...pnpmPackages(pnpmSource));
    return {
      name,
      workspaces,
      workspaceRoot: "workspaces" in data || pnpmSource !== undefined,
    };
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use public entry points for dependencies across package boundaries." },
  },
  create(context) {
    if (!isAbsolute(context.filename)) return {};
    const directory = dirname(context.filename);
    const owner = packageLookup();
    const { sourceCode } = context;

    function foreignPackage(path: string): Package | undefined {
      const from = owner(directory);
      const to = owner(path);
      return from !== undefined && to?.directory !== from.directory ? to : undefined;
    }

    function globTarget(request: string, cwd: string): Package | undefined {
      const parts = request.split("/");
      const wildcard = parts.findIndex((part) => globMagic.test(part));
      if (wildcard === -1) return foreignPackage(resolve(cwd, request));
      const prefix = resolve(cwd, ...parts.slice(0, wildcard));
      const target = foreignPackage(prefix);
      if (target !== undefined) return target;
      for (const match of globSync(parts.slice(wildcard).join("/"), { cwd: prefix }).sort()) {
        const found = foreignPackage(resolve(prefix, match));
        if (found !== undefined) return found;
      }
      return undefined;
    }

    function check(node: ESTree.Node | null | undefined, globBase?: string): void {
      if (node === null || node === undefined) return;
      const request = relativeSpecifier(sourceCode, node);
      if (request !== undefined) reportBoundary(node, request, globBase);
    }

    function reportBoundary(node: ESTree.Node, request: string, globBase?: string): void {
      const target =
        globBase === undefined
          ? foreignPackage(resolve(directory, request.split(/[?#]/u, 1)[0] ?? request))
          : globTarget(request, globBase);
      if (target === undefined) return;
      const entry =
        target.name === undefined
          ? "the target package's public entry point"
          : `a public entry point of ${target.name}`;
      context.report({
        node,
        message: `Use ${entry} instead of the cross-package path ${JSON.stringify(request)}.`,
      });
    }

    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source),
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression(node) {
        if (checkImportMeta(sourceCode, directory, node, check)) return;
        const [argument] = node.arguments;
        if (argument === undefined) return;
        if (isModuleCall(sourceCode, node.callee)) check(argument);
      },
    };
  },
});

function checkImportMeta(
  sourceCode: SourceCode,
  directory: string,
  node: ESTree.CallExpression,
  check: (entry: ESTree.Node | null | undefined, globBase?: string) => void,
): boolean {
  const { callee } = node;
  if (
    callee.type !== "MemberExpression" ||
    callee.object.type !== "MetaProperty" ||
    callee.object.meta.name !== "import"
  )
    return false;
  const [request, options] = node.arguments;
  const method = member(callee);
  if (method === "glob") {
    const base = value(sourceCode, property(options, "base")?.value);
    const cwd =
      typeof base === "string" && !base.includes("\0") && relativePath.test(base)
        ? resolve(directory, base)
        : directory;
    for (const entry of request?.type === "ArrayExpression" ? request.elements : [request]) {
      check(entry, cwd);
    }
  } else if (method === "resolve") {
    check(request);
  }
  return true;
}

function isModuleCall(sourceCode: SourceCode, callee: ESTree.Node): boolean {
  const method = member(callee);
  if (
    callee.type !== "Identifier" &&
    method !== "require" &&
    method !== "resolve" &&
    !mockMethods.has(method ?? "")
  )
    return false;
  const api = reference(sourceCode, callee);
  if (api === undefined) return false;
  const name = api.path.join(".");
  if (api.module === "" && ["require", "require.resolve", "module.require"].includes(name))
    return true;
  const [object, operation] = api.path;
  return (
    (api.module === "vitest" || api.module === "") &&
    (object === "vi" || object === "vitest") &&
    api.path.length === 2 &&
    mockMethods.has(operation ?? "")
  );
}

function packageLookup() {
  const owners = new Map<string, Package | undefined>();
  const manifests = new Map<string, ReturnType<typeof manifest>>();

  function read(directory: string) {
    if (!manifests.has(directory)) manifests.set(directory, manifest(directory));
    return manifests.get(directory);
  }

  function isWorkspace(directory: string): boolean {
    for (let root = dirname(directory); root !== directory; root = dirname(root)) {
      const path = relative(root, directory);
      let included = false;
      for (const pattern of read(root)?.workspaces ?? []) {
        const excluded = pattern.startsWith("!");
        if (matchesGlob(path, excluded ? pattern.slice(1) : pattern)) included = !excluded;
      }
      if (included) return true;
      if (dirname(root) === root || existsSync(join(root, ".git"))) break;
    }
    return false;
  }

  return function owner(path: string): Package | undefined {
    if (!owners.has(path)) {
      const parent = dirname(path);
      const data = read(path);
      const repositoryRoot = existsSync(join(path, ".git"));
      if (
        data !== undefined &&
        (data.name !== undefined || data.workspaceRoot || repositoryRoot || isWorkspace(path))
      ) {
        owners.set(path, { directory: path, name: data.name });
      } else {
        const inherited = parent === path || repositoryRoot ? undefined : owner(parent);
        owners.set(path, inherited ?? (data && { directory: path, name: data.name }));
      }
    }
    return owners.get(path);
  };
}

function relativeSpecifier(sourceCode: SourceCode, node: ESTree.Node): string | undefined {
  const request = value(sourceCode, node);
  if (typeof request === "string" && !request.includes("\0") && relativePath.test(request))
    return request;
  return undefined;
}
