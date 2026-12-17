import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSync, Visitor, type Node } from "oxc-parser";

import { repositoryRoot, runCommand } from "../git.ts";

const src = "packages/swarmready-tools/src";
const blocked = new Set(["module", "worker_threads", "vm"]);
const launcher = "worktree/git.ts";
const blocking = new Set([
  "realpathSync",
  "accessSync",
  "statSync",
  "spawnSync",
  "execSync",
  "execFileSync",
]);
const loaders = new Set(["createRequire", "getBuiltinModule", "binding", "Bun"]);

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
  const reports = new Map<string, Set<number>>();
  for (const [file, source] of files) {
    if (file.endsWith(".test.ts") || file.startsWith("test/")) continue;
    if (file.startsWith("worktree/") || file === "tools/worktree.ts") reachable.add(file);
    const parsed = parseSync(file, source);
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
        if (spawn) launchers.add(localName.value);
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
        (file.startsWith("worktree/") || file === "tools/worktree.ts") &&
        file !== launcher &&
        !(file === "worktree/linux-process.ts" && name === "statSync") &&
        typeof name === "string" &&
        blocking.has(name)
      )
        problems.add(
          src +
            "/" +
            file +
            ":" +
            source.slice(0, key.start).split("\n").length +
            ": swarmready-lint(worktree-program): Use the supervised async runner in worktree/git.ts for " +
            name +
            ".",
        );
      if (typeof name === "string" && loaders.has(name)) offsets.add(key.start);
    }
    new Visitor({
      ImportExpression({ source }) {
        if (source.type === "Literal" && typeof source.value === "string")
          dependency(source.value, source.start, false);
        else offsets.add(source.start);
      },
      ImportSpecifier({ imported }) {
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
  for (const file of reachable) {
    for (const target of dependencies.get(file) ?? []) reachable.add(target);
    for (const start of reports.get(file) ?? []) report(file, files.get(file) ?? "", start);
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
