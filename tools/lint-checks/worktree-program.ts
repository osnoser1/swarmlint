import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSync, Visitor, type Node } from "oxc-parser";

import { repositoryRoot, runCommand } from "../git.ts";

const src = "packages/swarmready-tools/src";
const blocked = new Set(["module", "worker_threads", "vm"]);
const launcher = "worktree/git.ts";
const blocking = new Set([
  "existsSync",
  "realpathSync",
  "accessSync",
  "statSync",
  "spawnSync",
  "execSync",
  "execFileSync",
]);
const loaders = new Set(["require", "createRequire", "getBuiltinModule", "binding", "Bun"]);
// A Git handle lives only as long as the pass that selected it. Only these
// entry points may start a pass. The retire slice adds its own entry point.
const selector = "worktree/git-program.ts";
const selectionEntries = new Set(["worktree/inventory.ts"]);

// A consumer may use launch results, but must not expose the launcher
// itself or a function that forwards its result unchanged.
function forwards(node: Node | null, names: Set<string>): boolean {
  if (!node) return false;
  switch (node.type) {
    case "Identifier":
      return names.has(node.name);
    case "MemberExpression":
      return node.object.type !== "CallExpression" && forwards(node.object, names);
    case "ObjectExpression":
      return node.properties.some((p) =>
        forwards(p.type === "SpreadElement" ? p.argument : p.value, names),
      );
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "FunctionDeclaration":
      return forwards(node.body, names);
    case "BlockStatement":
      return node.body.some((s) => s.type === "ReturnStatement" && forwards(s.argument, names));
    case "AwaitExpression":
      return forwards(node.argument, names);
    case "CallExpression":
      return (
        node.arguments.some((arg) => arg.type === "SpreadElement") && forwards(node.callee, names)
      );
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return forwards(node.expression, names);
    default:
      return false;
  }
}

// Follow local imports, including barrels outside worktree/. The parser links
// named imports exported under a different name back to their source module.
export function checkProgramImports(files: ReadonlyMap<string, string>): string[] {
  const problems = new Set<string>();
  const reachable = new Set<string>();
  const dependencies = new Map<string, Set<string>>();
  const blockingReports = new Map<string, Map<number, string>>();
  const reports = new Map<string, Set<number>>();
  for (const [file, source] of files) {
    if (file.endsWith(".test.ts") || file.startsWith("test/")) continue;
    if ((file.startsWith("worktree/") || file === "tools/worktree.ts") && file !== launcher)
      reachable.add(file);
    const parsed = parseSync(file, source);
    checkSelection(file, source, parsed.module);
    const unsafe = new Map<number, string>();
    blockingReports.set(file, unsafe);
    const scanner = file === "worktree/linux-process.ts" || file === "worktree/observation.ts";
    const allowedStats = new Set<number>();
    // Limit stat to the isolated scanner and unrelated temporary-file cleanup.
    for (const statement of parsed.program.body) {
      const decl = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (
        (file === "shared/files.ts" &&
          decl?.type === "FunctionDeclaration" &&
          decl.id?.name === "sweepTemporaries") ||
        (file === "worktree/linux-process.ts" &&
          ((decl?.type === "FunctionDeclaration" && decl.id?.name === "privatePath") ||
            (decl?.type === "VariableDeclaration" &&
              decl.declarations.some((d) => d.id.type === "Identifier" && d.id.name === "proc"))))
      ) {
        new Visitor({
          CallExpression({ callee }) {
            if (callee.type === "Identifier" && callee.name === "statSync")
              allowedStats.add(callee.start);
          },
        }).visit({ ...parsed.program, body: [statement] });
      }
    }
    const offsets = new Set<number>();
    reports.set(file, offsets);
    const imports = new Set<string>();
    dependencies.set(file, imports);
    const launchers = new Set<string>();
    const handles = new Set<string>();
    function dependency(name: string, start: number, exported: boolean) {
      const root = "/" + src + "/";
      const path = name.startsWith(".")
        ? fileURLToPath(new URL(name, "file://" + root + file))
        : undefined;
      if (path !== undefined && !path.startsWith(root)) {
        offsets.add(start);
        return false;
      }
      const target = path?.slice(root.length) ?? name;
      const child = target === "child_process" || target === "node:child_process";
      const spawn = child || target === launcher;
      if (
        file !== launcher &&
        (target === "fs/promises" ||
          target === "node:fs/promises" ||
          (exported && (target === "fs" || target === "node:fs")))
      )
        offsets.add(start);
      if (exported && spawn) report(file, source, start);
      else if (
        (child && file !== launcher) ||
        blocked.has(target.replace(/^node:/u, "")) ||
        target.startsWith("test/") ||
        target.endsWith(".test.ts") ||
        target === "shared/process.ts" ||
        target === "shared/git.ts"
      )
        offsets.add(start);
      else if (files.has(target)) imports.add(target);
      return spawn;
    }
    for (const { moduleRequest, entries } of parsed.module.staticImports) {
      const spawn = dependency(moduleRequest.value, moduleRequest.start, false);
      for (const { localName, importName } of entries) {
        if (spawn) {
          launchers.add(localName.value);
          if (
            file !== launcher &&
            (importName.name === null ||
              importName.name === "observe" ||
              (importName.name === "scanRealpath" && file !== "worktree/containers.ts") ||
              (importName.name === "scanTool" && !scanner))
          )
            offsets.add(moduleRequest.start);
        }
        if (
          file !== launcher &&
          /^(?:node:)?fs$/u.test(moduleRequest.value) &&
          (importName.name === null ||
            importName.name === "default" ||
            importName.name === "promises")
        )
          offsets.add(moduleRequest.start);
        if (importName.name === "ResolvedProgram") handles.add(localName.value);
      }
    }
    if (file !== launcher && launchers.size > 0) {
      for (const statement of parsed.program.body) {
        if (
          statement.type === "ExportDefaultDeclaration" &&
          forwards(statement.declaration, launchers)
        )
          report(file, source, statement.start);
        const decl =
          statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
        if (decl?.type === "VariableDeclaration") {
          for (const { id, init } of decl.declarations)
            if (id.type === "Identifier" && forwards(init, launchers)) launchers.add(id.name);
        } else if (decl?.type === "FunctionDeclaration" && decl.id && forwards(decl, launchers))
          launchers.add(decl.id.name);
      }
    }
    for (const { entries } of parsed.module.staticExports)
      for (const { moduleRequest, localName, start } of entries)
        if (moduleRequest) dependency(moduleRequest.value, moduleRequest.start, true);
        else if (localName.name !== null && launchers.has(localName.name))
          report(file, source, start);
    function checkKey(key: Node) {
      const name =
        key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : undefined;
      if (
        file !== launcher &&
        !(file === "worktree/linux-process.ts" && name === "statSync") &&
        !(file === "shared/files.ts" && name === "statSync") &&
        typeof name === "string" &&
        blocking.has(name)
      )
        unsafe.set(key.start, name);
      if (typeof name === "string" && loaders.has(name)) offsets.add(key.start);
    }
    const readerImports = new Set<number>();
    new Visitor({
      VariableDeclarator({ id, init }) {
        if (
          file === "worktree/git-program.ts" &&
          id.type === "ObjectPattern" &&
          id.properties.length === 1 &&
          init?.type === "AwaitExpression" &&
          init.argument.type === "ImportExpression"
        ) {
          const key = id.properties[0];
          if (
            key?.type === "Property" &&
            !key.computed &&
            key.key.type === "Identifier" &&
            key.key.name === "outside" &&
            init.argument.source.type === "Literal" &&
            init.argument.source.value === "./git.ts"
          )
            readerImports.add(init.argument.source.start);
        }
      },
      ImportExpression({ source }) {
        if (source.type === "Literal" && typeof source.value === "string") {
          const spawn = dependency(source.value, source.start, false);
          if (
            file !== launcher &&
            !readerImports.has(source.start) &&
            (spawn || /^(?:node:)?fs$/u.test(source.value))
          )
            offsets.add(source.start);
        } else offsets.add(source.start);
      },
      Identifier({ name, start }) {
        if (
          file !== launcher &&
          name === "statSync" &&
          (file === "worktree/linux-process.ts" || file === "shared/files.ts") &&
          !allowedStats.has(start)
        )
          unsafe.set(start, name);
      },
      ImportSpecifier({ imported, local }) {
        if (
          imported.type === "Identifier" &&
          imported.name === "statSync" &&
          local.name === "statSync"
        ) {
          allowedStats.add(imported.start);
          allowedStats.add(local.start);
        }
        checkKey(imported);
      },
      MemberExpression({ property }) {
        checkKey(property);
      },
      Property({ key }) {
        checkKey(key);
      },
      CallExpression({ callee, arguments: args }) {
        const first = args[0];
        if (
          (callee.type === "Identifier" && callee.name === "require") ||
          (callee.type === "MemberExpression" &&
            callee.computed &&
            first?.type === "Literal" &&
            typeof first.value === "string" &&
            /^(?:node:)?(?:child_process|fs(?:\/promises)?)$/u.test(first.value))
        )
          offsets.add(callee.start);
        if (
          callee.type === "Identifier" &&
          launchers.has(callee.name) &&
          first?.type === "TSAsExpression" &&
          first.typeAnnotation.type === "TSNeverKeyword"
        )
          offsets.add(first.start);
      },
      TSAsExpression({ typeAnnotation: type }) {
        if (type.type !== "TSTypeReference") return;
        const name = type.typeName.type === "TSQualifiedName" ? type.typeName.right : type.typeName;
        if (
          name.type === "Identifier" &&
          (name.name === "ResolvedProgram" || handles.has(name.name))
        )
          offsets.add(type.start);
      },
    }).visit(parsed.program);
  }
  reachable.add(launcher);
  for (const file of reachable) {
    for (const [start, name] of blockingReports.get(file) ?? []) {
      const line = files.get(file)?.slice(0, start).split("\n").length;
      problems.add(
        `${src}/${file}:${line}: swarmready-lint(worktree-program): Use the supervised async runner in worktree/git.ts for ${name}.`,
      );
    }
    for (const target of dependencies.get(file) ?? []) reachable.add(target);
    for (const start of reports.get(file) ?? []) report(file, files.get(file) ?? "", start);
  }
  // Reject any route to withGitSelection outside the approved entry points:
  // a named import or re-export, a namespace, a barrel or a dynamic import.
  function checkSelection(
    file: string,
    source: string,
    module: ReturnType<typeof parseSync>["module"],
  ) {
    if (selectionEntries.has(file) || file === selector) return;
    const root = "/" + src + "/";
    const selects = (name: string) =>
      name.startsWith(".") &&
      fileURLToPath(new URL(name, "file://" + root + file)) === root + selector;
    // Type-only entries carry no value. Any other non-name entry carries the whole module.
    const reaches = (request: string, name: { kind: string; name: string | null }, type: boolean) =>
      selects(request) && !type && (name.kind !== "Name" || name.name === "withGitSelection");
    const starts: number[] = [];
    for (const { moduleRequest, entries } of module.staticImports)
      for (const { importName, isType } of entries)
        if (reaches(moduleRequest.value, importName, isType)) starts.push(moduleRequest.start);
    for (const { entries } of module.staticExports)
      for (const { moduleRequest, importName, isType, start } of entries)
        if (moduleRequest && reaches(moduleRequest.value, importName, isType)) starts.push(start);
    for (const { moduleRequest } of module.dynamicImports) {
      const text = source
        .slice(moduleRequest.start, moduleRequest.end)
        .replace(/^["'`]|["'`]$/gu, "");
      if (selects(text)) starts.push(moduleRequest.start);
    }
    for (const start of starts) {
      const line = source.slice(0, start).split("\n").length;
      problems.add(
        `${src}/${file}:${line}: swarmready-lint(worktree-program): Start a Git selection only in ${[...selectionEntries].join(", ")}. Read the running pass's Git with gitProgram().`,
      );
    }
  }
  function report(file: string, source: string, start: number) {
    const line = source.slice(0, start).split("\n").length;
    problems.add(
      `${src}/${file}:${line}: swarmready-lint(worktree-program): Import launchers directly from worktree/git.ts and pass resolver-issued programs.`,
    );
  }
  return [...problems].sort();
}

if (import.meta.main) {
  const files = new Map(
    globSync("**/*.ts", { cwd: src })
      .filter((file) => !file.endsWith(".test.ts") && !file.startsWith("test/"))
      .map((file) => [file, readFileSync(join(src, file), "utf8")]),
  );
  const problems = checkProgramImports(files);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  const test = "packages/swarmready-tools/src/worktree/git-program.types.test.ts";
  const tsrs = fileURLToPath(new URL("../../node_modules/tsrs/bin/tsrs", import.meta.url));
  const result = runCommand(
    process.execPath,
    [
      tsrs,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "ESNext",
      "--module",
      "NodeNext",
      "--allowImportingTsExtensions",
      "--types",
      "node",
      test,
    ],
    repositoryRoot(),
  );
  if (result.status !== 0) {
    for (const problem of (result.stdout + result.stderr).trim().split("\n")) {
      console.error(
        `${test}:1: swarmready-lint(worktree-program): ${problem} Use resolver-issued programs for worktree process launches.`,
      );
    }
    process.exitCode = 1;
  }
}
