// Static AST guard rail for the worktree runner and Git-selection boundaries (#586).
//
// Limits: the runtime ResolvedProgram/GitProgram guards and branded types are the
// enforcement boundary; this lint is a fast static guard rail to catch accidental
// bypasses and common dynamic-loader patterns early, not an airtight sandbox against
// adversarial JavaScript.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { posix, sep } from "node:path";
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
// Callback node:fs APIs run on the libuv pool with no deadline (#586).
const blockingFsAsync = new Set(["realpath", "stat", "access"]);
const loaders = new Set([
  "require",
  "createRequire",
  "getBuiltinModule",
  "binding",
  "Bun",
  "eval",
  "dlopen",
]);
const linuxProcessExports = new Set(["mountOf", "canonicalPath", "linuxPaths"]);
const mutatorCallers = new Set([
  "worktree/release.ts",
  "worktree/remove.ts",
  "worktree/retire.ts",
  "worktree/retire-run.ts",
]);
// A Git handle lives only as long as the pass that selected it. Only these
// entry points may start a pass. The retire slice adds its own entry point.
const selector = "worktree/git-program.ts";
const selectionEntries = new Set(["worktree/inventory.ts", "worktree/retire-run.ts"]);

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
    checkSelection(file, source, parsed);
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
      let path: string | undefined;
      // Absolute paths and any URL scheme other than node: builtins fail closed
      // (closing file:, data:, https:, etc. per #586).
      if (name.startsWith("/") || (/^[a-z][a-z0-9+.-]*:/iu.test(name) && !/^node:/iu.test(name))) {
        offsets.add(start);
        return false;
      }
      try {
        // Node loads .//git.ts as git.ts, so collapse repeated slashes.
        path = name.startsWith(".")
          ? posix.normalize(fileURLToPath(new URL(name, "file://" + root + file)))
          : undefined;
      } catch {
        // A specifier Node cannot map to a file path fails closed.
        offsets.add(start);
        return false;
      }
      if (path !== undefined && !path.startsWith(root)) {
        offsets.add(start);
        return false;
      }
      const target = path?.slice(root.length) ?? name;
      const child = target === "child_process" || target === "node:child_process";
      const spawn = child || target.toLowerCase() === launcher.toLowerCase();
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
      const isFs = /^(?:node:)?fs$/u.test(moduleRequest.value);
      for (const { localName, importName } of entries) {
        if (spawn) {
          launchers.add(localName.value);
          if (
            file !== launcher &&
            (importName.name === null ||
              importName.name === "observe" ||
              importName.name === "writeOutside" ||
              (importName.name === "superviseMutator" && !mutatorCallers.has(file)) ||
              (importName.name === "scanRealpath" && file !== "worktree/containers.ts") ||
              (importName.name === "scanTool" && !scanner))
          )
            offsets.add(moduleRequest.start);
        }
        if (file !== launcher && isFs) {
          if (
            importName.name === null ||
            importName.name === "default" ||
            importName.name === "promises"
          )
            offsets.add(moduleRequest.start);
          if (importName.name !== null && blockingFsAsync.has(importName.name))
            unsafe.set(moduleRequest.start, importName.name);
          // #586: allowlisted files may not rename statSync (including via string-literal import).
          if (
            importName.name === "statSync" &&
            (file === "worktree/linux-process.ts" || file === "shared/files.ts") &&
            localName.value !== "statSync"
          )
            unsafe.set(moduleRequest.start, "statSync");
        }
        if (importName.name === "ResolvedProgram" || importName.name === "GitProgram")
          handles.add(localName.value);
      }
    }
    if (file === "worktree/linux-process.ts") {
      for (const { entries } of parsed.module.staticExports)
        for (const { exportName, start } of entries)
          if (exportName.name !== null && !linuxProcessExports.has(exportName.name))
            offsets.add(start);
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
    // process, module and the global object expose dynamic loaders under any
    // computed key, so only literal keys and const Symbol bindings may index them.
    const ambient = new Set(["process", "globalThis", "global", "module"]);
    const ambientFns = new Set<string>();
    const symbols = new Set<string>();
    const bare = (node: Node): Node =>
      node.type === "ParenthesizedExpression" ||
      node.type === "ChainExpression" ||
      node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression" ||
      node.type === "TSNonNullExpression"
        ? bare(node.expression)
        : node;
    const ambientObject = (node: Node): boolean => {
      const value = bare(node);
      if (value.type === "Identifier") return ambient.has(value.name);
      if (value.type === "CallExpression") {
        const callee = bare(value.callee);
        return callee.type === "Identifier" && ambientFns.has(callee.name);
      }
      if (value.type === "LogicalExpression")
        return ambientObject(value.left) || ambientObject(value.right);
      if (value.type === "ConditionalExpression")
        return ambientObject(value.consequent) || ambientObject(value.alternate);
      if (value.type === "SequenceExpression")
        return value.expressions.some((expr) => ambientObject(expr));
      if (value.type === "ArrayExpression")
        return value.elements.some((el) => el !== null && ambientObject(el as Node));
      if (value.type === "ObjectExpression")
        return value.properties.some((prop) =>
          prop.type === "SpreadElement" ? ambientObject(prop.argument) : ambientObject(prop.value),
        );
      if (value.type !== "MemberExpression") return false;
      if (ambientObject(value.object)) {
        if (value.object.type === "ArrayExpression" || value.object.type === "ObjectExpression")
          return true;
      }
      const key = value.computed
        ? value.property.type === "Literal"
          ? value.property.value
          : undefined
        : value.property.type === "Identifier"
          ? value.property.name
          : undefined;
      return typeof key === "string" && ambient.has(key);
    };
    const returnsAmbient = (body: Node | null | undefined): boolean => {
      if (!body) return false;
      if (body.type !== "BlockStatement") return ambientObject(body);
      let found = false;
      new Visitor({
        ReturnStatement({ argument }) {
          if (argument && ambientObject(argument as Node)) found = true;
        },
      }).visit({ ...parsed.program, body: body.body });
      return found;
    };
    const collectAmbientFromPattern = (pattern: Node, sourceNode: Node | null) => {
      if (!sourceNode || !ambientObject(sourceNode)) return;
      if (pattern.type === "Identifier") {
        ambient.add(pattern.name);
        return;
      }
      if (pattern.type === "ArrayPattern") {
        for (const el of pattern.elements) {
          if (el === null) continue;
          if (el.type === "RestElement") collectAmbientFromPattern(el.argument as Node, sourceNode);
          else collectAmbientFromPattern(el as Node, sourceNode);
        }
        return;
      }
      if (pattern.type === "ObjectPattern") {
        for (const prop of pattern.properties) {
          if (prop.type === "RestElement") {
            if (prop.argument.type === "Identifier") ambient.add(prop.argument.name);
            continue;
          }
          if (prop.computed) {
            offsets.add(prop.key.start);
            continue;
          }
          const keyName =
            prop.key.type === "Identifier"
              ? prop.key.name
              : prop.key.type === "Literal" && typeof prop.key.value === "string"
                ? prop.key.value
                : undefined;
          if (keyName !== undefined && ambient.has(keyName) && prop.value.type === "Identifier")
            ambient.add(prop.value.name);
        }
      }
    };
    // Fixed-point pass for ambient bindings, ambient-returning functions, and const Symbol keys (#586).
    for (let pass = 0; pass < 3; pass++) {
      const beforeSize = ambient.size + ambientFns.size;
      new Visitor({
        FunctionDeclaration({ id, body }) {
          if (id && returnsAmbient(body as Node | null)) ambientFns.add(id.name);
        },
        VariableDeclaration({ kind, declarations }) {
          for (const { id, init } of declarations) {
            collectAmbientFromPattern(id as Node, init as Node | null);
            if (id.type === "Identifier" && init) {
              const value = bare(init);
              if (
                (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") &&
                returnsAmbient(value.body as Node | null)
              )
                ambientFns.add(id.name);
              if (kind === "const") {
                const callee = value.type === "CallExpression" ? value.callee : undefined;
                if (
                  (callee?.type === "Identifier" && callee.name === "Symbol") ||
                  (callee?.type === "MemberExpression" &&
                    !callee.computed &&
                    callee.object.type === "Identifier" &&
                    callee.object.name === "Symbol" &&
                    callee.property.type === "Identifier" &&
                    callee.property.name === "for")
                )
                  symbols.add(id.name);
              }
            }
          }
        },
        AssignmentExpression({ left, right }) {
          collectAmbientFromPattern(left as Node, right as Node);
        },
        AssignmentPattern({ left, right }) {
          collectAmbientFromPattern(left as Node, right as Node);
        },
      }).visit(parsed.program);
      if (ambient.size + ambientFns.size === beforeSize) break;
    }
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
        if (
          file !== launcher &&
          (name === "require" || name === "getBuiltinModule" || name === "eval")
        )
          offsets.add(start);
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
      MemberExpression({ object, property, computed }) {
        checkKey(property);
        if (
          computed &&
          ambientObject(object) &&
          !(property.type === "Literal" && typeof property.value === "string") &&
          !(property.type === "Identifier" && symbols.has(property.name))
        )
          offsets.add(property.start);
      },
      Property({ key }) {
        checkKey(key);
      },
      NewExpression({ callee, start }) {
        if (file !== launcher && callee.type === "Identifier" && callee.name === "Function")
          offsets.add(start);
      },
      CallExpression({ callee, arguments: args }) {
        if (file !== launcher && callee.type === "Identifier" && callee.name === "Function")
          offsets.add(callee.start);
        for (const arg of args) if (ambientObject(arg as Node)) offsets.add(arg.start);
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
          (name.name === "ResolvedProgram" || name.name === "GitProgram" || handles.has(name.name))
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
  // a named import or re-export, a namespace, a barrel, a dynamic import,
  // require, or any other string that names the module. Entry points may
  // only call it with an inline callback that calls a function declared in
  // the same file, so they cannot export, alias or forward it.
  function checkSelection(file: string, source: string, parsed: ReturnType<typeof parseSync>) {
    if (file === selector) return;
    const entry = selectionEntries.has(file);
    const root = file.startsWith("worktree/") || file === "tools/worktree.ts";
    const starts = new Map<number, string>();
    const outside =
      "Start a Git selection only in " +
      [...selectionEntries].join(", ") +
      ". Read the running pass's Git with gitProgram().";
    const forwarded =
      "Call withGitSelection here only with an inline callback that passes plain names to a function declared at the top of this file. Never export, alias or pass it on.";
    const builtinModuleLoader =
      "Do not load node:module or pass a dynamic specifier to getBuiltinModule; call process.getBuiltinModule with a literal non-module builtin name or import it statically.";
    // undefined: not a file specifier. Malformed or foreign URL schemes fail closed (#586).
    // In worktree roots, dependency() already rejects foreign URL schemes without emitting
    // a misleading Git-selection diagnostic.
    const target = (name: string): string | undefined => {
      const rootDir = "/" + src + "/";
      try {
        let url: URL;
        if (name.startsWith(".")) url = new URL(name, "file://" + rootDir + file);
        else if (name.startsWith("/")) url = new URL(name, "file:///");
        else if (/^file:/iu.test(name)) url = new URL(name);
        else if (/^[a-z][a-z0-9+.-]*:/iu.test(name) && !/^(?:node|bun):/iu.test(name))
          return root ? undefined : "invalid";
        else return undefined;
        const path = posix.normalize(fileURLToPath(url));
        return path.toLowerCase().endsWith((rootDir + selector).toLowerCase()) ? selector : path;
      } catch {
        return "invalid";
      }
    };
    const selects = (name: string) => target(name) === selector;
    const blocked = (name: string) => ["invalid", selector].includes(target(name) ?? "");
    const locals = new Set<string>();
    const sources = new Set<number>();
    const createRequires = new Set<string>();
    const moduleNamespaces = new Set<string>();
    const requireFns = new Set<string>(["require"]);
    for (const { moduleRequest, entries } of parsed.module.staticImports) {
      sources.add(moduleRequest.start);
      if (target(moduleRequest.value) === "invalid") starts.set(moduleRequest.start, outside);
      if (moduleRequest.value === "node:module" || moduleRequest.value === "module") {
        for (const { importName, localName, isType } of entries) {
          if (isType) continue;
          if (importName.name === "createRequire") createRequires.add(localName.value);
          else if (importName.kind === "NamespaceObject" || importName.name === "default")
            moduleNamespaces.add(localName.value);
        }
      }
      if (!selects(moduleRequest.value)) continue;
      for (const { importName, localName, isType } of entries) {
        if (isType) continue;
        if (importName.kind !== "Name") starts.set(moduleRequest.start, outside);
        else if (importName.name === "withGitSelection") {
          if (entry) locals.add(localName.value);
          else starts.set(moduleRequest.start, outside);
        }
      }
    }
    // Type-only entries carry no value. Any other non-name entry carries the whole module.
    for (const { entries } of parsed.module.staticExports)
      for (const { moduleRequest, importName, isType, start } of entries) {
        if (!moduleRequest) continue;
        sources.add(moduleRequest.start);
        if (isType || !blocked(moduleRequest.value)) continue;
        if (importName.kind !== "Name" || importName.name === "withGitSelection")
          starts.set(start, outside);
      }
    const unwrap = (node: Node): Node =>
      node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node;
    const text = (node: Node) => {
      const value = unwrap(node);
      if (value.type === "Literal" && typeof value.value === "string") return value.value;
      if (value.type === "TemplateLiteral" && value.expressions.length === 0)
        return value.quasis[0]?.value.cooked ?? undefined;
      return undefined;
    };
    // Top-level function declarations an entry point's callback may call.
    // A name that appears anywhere else, except as a callee, may be shadowed.
    const declared = new Map<string, number>();
    for (const statement of parsed.program.body) {
      const decl = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (decl?.type === "FunctionDeclaration" && decl.id)
        declared.set(decl.id.name, decl.id.start);
    }
    const callees = new Set<number>();
    const shadowed = new Set<string>();
    if (entry) {
      new Visitor({
        CallExpression({ callee }) {
          callees.add(callee.start);
        },
      }).visit(parsed.program);
      new Visitor({
        Identifier({ name, start }) {
          if (declared.has(name) && declared.get(name) !== start && !callees.has(start))
            shadowed.add(name);
        },
      }).visit(parsed.program);
    }
    const inline = (node: Node | undefined) => {
      if (
        (node?.type !== "ArrowFunctionExpression" && node?.type !== "FunctionExpression") ||
        node.body === null ||
        node.params.length > 0
      )
        return false;
      const body =
        node.body.type === "BlockStatement"
          ? node.body.body.length === 1 && node.body.body[0]?.type === "ReturnStatement"
            ? node.body.body[0].argument
            : null
          : node.body;
      const call = body && unwrap(body.type === "AwaitExpression" ? body.argument : body);
      // Arguments are bare names, so the callback runs no other code in the pass.
      return (
        call?.type === "CallExpression" &&
        call.callee.type === "Identifier" &&
        declared.has(call.callee.name) &&
        !shadowed.has(call.callee.name) &&
        call.arguments.every((arg) => arg.type === "Identifier")
      );
    };
    const isCreateRequireCall = (node: Node): boolean => {
      const unwrapped = unwrap(node);
      if (unwrapped.type !== "CallExpression") return false;
      const callee = unwrap(unwrapped.callee);
      if (callee.type === "Identifier" && createRequires.has(callee.name)) return true;
      if (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.object.type === "Identifier" &&
        moduleNamespaces.has(callee.object.name) &&
        callee.property.type === "Identifier" &&
        callee.property.name === "createRequire"
      )
        return true;
      return false;
    };
    // Track local bindings created from createRequire(...) so non-worktree
    // files cannot bypass selection via aliases or computed specifiers (#586).
    new Visitor({
      VariableDeclarator({ id, init }) {
        if (id.type === "Identifier" && init && isCreateRequireCall(init)) requireFns.add(id.name);
      },
    }).visit(parsed.program);
    const calls = new Set<number>();
    const directCreateRequireCalls = new Set<number>();
    const directGetBuiltinModuleCalls = new Set<number>();
    new Visitor({
      ImportExpression({ source: specifier, start }) {
        const value = text(specifier);
        // The launcher boundary already reports computed imports in worktree roots.
        if (value === undefined ? !root : blocked(value)) starts.set(start, outside);
      },
      Literal(node) {
        if (typeof node.value === "string") {
          if (!sources.has(node.start) && selects(node.value)) starts.set(node.start, outside);
          if (
            !root &&
            node.value === "getBuiltinModule" &&
            !directGetBuiltinModuleCalls.has(node.start)
          )
            starts.set(node.start, builtinModuleLoader);
        }
      },
      TemplateLiteral(node) {
        const value = node.expressions.length === 0 ? node.quasis[0]?.value.cooked : undefined;
        if (value != null) {
          if (selects(value)) starts.set(node.start, outside);
          else if (
            !root &&
            value === "getBuiltinModule" &&
            !directGetBuiltinModuleCalls.has(node.start)
          )
            starts.set(node.start, builtinModuleLoader);
        }
      },
      NewExpression({ callee, arguments: args, start }) {
        // #586: reject computed/interpolated 2-arg new URL(spec, base) outside worktree.
        if (
          !root &&
          callee.type === "Identifier" &&
          callee.name === "URL" &&
          args.length >= 2 &&
          args[0] !== undefined
        ) {
          const value = text(args[0] as Node);
          if (value === undefined || blocked(value)) starts.set(start, outside);
        }
      },
      CallExpression({ callee, arguments: args, start }) {
        if (callee.type === "Identifier" && locals.has(callee.name)) {
          calls.add(callee.start);
          if (args.length !== 1 || !inline(args[0] as Node)) starts.set(callee.start, forwarded);
        }
        if (callee.type === "Identifier" && createRequires.has(callee.name)) {
          directCreateRequireCalls.add(callee.start);
        }
        if (root) return;
        // #586: non-worktree dynamic loader checks (require, createRequire, getBuiltinModule, Reflect.get).
        const first = args[0] as Node | undefined;
        if (
          (callee.type === "Identifier" && requireFns.has(callee.name)) ||
          isCreateRequireCall(callee)
        ) {
          const value = first === undefined ? undefined : text(first);
          if (value === undefined || blocked(value)) starts.set(start, outside);
        }
        if (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.object.type === "Identifier" &&
          callee.object.name === "Reflect" &&
          callee.property.type === "Identifier" &&
          callee.property.name === "get" &&
          first?.type === "Identifier" &&
          moduleNamespaces.has(first.name)
        ) {
          starts.set(start, outside);
        }
        if (
          callee.type === "MemberExpression" &&
          ((!callee.computed &&
            callee.property.type === "Identifier" &&
            callee.property.name === "getBuiltinModule") ||
            (callee.computed && text(callee.property as Node) === "getBuiltinModule"))
        ) {
          directGetBuiltinModuleCalls.add(callee.property.start);
          const value = first === undefined ? undefined : text(first);
          if (value === undefined || value === "module" || value === "node:module")
            starts.set(start, builtinModuleLoader);
        }
      },
      Identifier({ name, start }) {
        if (locals.has(name) && !calls.has(start)) starts.set(start, forwarded);
        if (root) return;
        if (name === "getBuiltinModule" && !directGetBuiltinModuleCalls.has(start))
          starts.set(start, builtinModuleLoader);
        // Reject detached/returned/aliased createRequire references outside direct calls (r1).
        if (createRequires.has(name) && !directCreateRequireCalls.has(start))
          starts.set(start, outside);
      },
    }).visit(parsed.program);
    // The import specifier names the binding; every other reference is a use.
    for (const { entries } of parsed.module.staticImports)
      for (const { localName } of entries) starts.delete(localName.start);
    for (const [start, message] of starts) {
      const line = source.slice(0, start).split("\n").length;
      problems.add(`${src}/${file}:${line}: swarmready-lint(worktree-program): ${message}`);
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

function errorCode(err: unknown): string {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
    ? err.code
    : String(err);
}

function isValidUtf8(buf: Buffer): boolean {
  return Buffer.compare(Buffer.from(buf.toString("utf8"), "utf8"), buf) === 0;
}

export function collectProgramFiles(
  rootDir: string,
  displayPrefix = src,
): { files: Map<string, string>; problems: string[] } {
  const files = new Map<string, string>();
  const problems: string[] = [];
  const sepBuf = Buffer.from(sep);
  const visitedDirs = new Set<string>();
  try {
    const rootStat = statSync(rootDir);
    visitedDirs.add(`${rootStat.dev}:${rootStat.ino}`);
  } catch {
    // readdirSync below reports the exact error for rootDir.
  }

  function walk(dirBuf: Buffer, relPrefix: string) {
    let entries;
    try {
      entries = readdirSync(dirBuf, { encoding: "buffer", withFileTypes: true });
    } catch (err) {
      const display = relPrefix ? `${displayPrefix}/${relPrefix}` : displayPrefix;
      problems.push(
        `${display}:1: swarmready-lint(worktree-program): Cannot read directory (${errorCode(err)}); restore read permissions or remove the directory.`,
      );
      return;
    }
    entries.sort((a, b) => Buffer.compare(a.name, b.name));
    for (const entry of entries) {
      const nameBuf = entry.name;
      const validUtf8 = isValidUtf8(nameBuf);
      const nameStr = nameBuf.toString("utf8");
      const rel = relPrefix ? `${relPrefix}/${nameStr}` : nameStr;
      if (rel === "test" || rel.startsWith("test/")) continue;
      if (!validUtf8) {
        problems.push(
          `${displayPrefix}/${rel}:1: swarmready-lint(worktree-program): Non-UTF-8 file name cannot be checked reliably; rename the entry to valid UTF-8.`,
        );
        continue;
      }
      const fullBuf = Buffer.concat([dirBuf, sepBuf, nameBuf]);
      if (entry.isSymbolicLink()) {
        if (nameStr.endsWith(".test.ts")) continue;
        let st;
        try {
          st = statSync(fullBuf);
        } catch (err) {
          problems.push(
            `${displayPrefix}/${rel}:1: swarmready-lint(worktree-program): Cannot follow symlink (${errorCode(err)}); fix the symlink target or remove the dangling link.`,
          );
          continue;
        }
        if (st.isDirectory()) {
          const id = `${st.dev}:${st.ino}`;
          if (visitedDirs.has(id)) {
            problems.push(
              `${displayPrefix}/${rel}:1: swarmready-lint(worktree-program): Symlink directory cycle detected (ELOOP); remove the cyclic symlink.`,
            );
            continue;
          }
          visitedDirs.add(id);
          walk(fullBuf, rel);
          continue;
        }
        if (!st.isFile() || !nameStr.endsWith(".ts")) continue;
      } else if (entry.isDirectory()) {
        walk(fullBuf, rel);
        continue;
      } else if (!entry.isFile() || !nameStr.endsWith(".ts") || nameStr.endsWith(".test.ts")) {
        continue;
      }
      try {
        files.set(rel, readFileSync(fullBuf, "utf8"));
      } catch (err) {
        problems.push(
          `${displayPrefix}/${rel}:1: swarmready-lint(worktree-program): Cannot read file (${errorCode(err)}); restore read permissions or remove the file.`,
        );
      }
    }
  }

  walk(Buffer.from(rootDir), "");
  return { files, problems };
}

export function runWorktreeProgramCli(
  argv: readonly string[] = [],
  reportError: (line: string) => void = (line) => {
    console.error(line);
  },
): number {
  const srcFlagIndex = argv.indexOf("--src");
  const customSrc = srcFlagIndex >= 0 ? argv[srcFlagIndex + 1] : undefined;
  const rootDir = customSrc ?? src;
  const { files, problems: readProblems } = collectProgramFiles(
    rootDir,
    customSrc !== undefined ? rootDir : src,
  );
  const problems = [...readProblems, ...checkProgramImports(files)].sort();
  for (const problem of problems) reportError(problem);
  let exitCode = problems.length > 0 ? 1 : 0;
  if (customSrc === undefined) {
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
        reportError(
          `${test}:1: swarmready-lint(worktree-program): ${problem} Use resolver-issued programs for worktree process launches.`,
        );
      }
      exitCode = 1;
    }
  }
  return exitCode;
}

if (import.meta.main) {
  process.exitCode = runWorktreeProgramCli(process.argv.slice(2));
}
