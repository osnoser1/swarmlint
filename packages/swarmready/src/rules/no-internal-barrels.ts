import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

import { unwrap } from "./process/kill.ts";
import { variable } from "./test-determinism/ast.ts";

// Oxlint loads the plugin once per worker. Cache both package exports and directory walks.
const packages = new Map<string, ReadonlySet<string>>();
const directories = new Map<string, ReadonlySet<string>>();
const noExports: ReadonlySet<string> = new Set();

function packageExports(directory: string): ReadonlySet<string> {
  const cached = directories.get(directory);
  if (cached !== undefined) return cached;
  let result: ReadonlySet<string>;
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    let entries = packages.get(directory);
    if (entries === undefined) {
      const paths = new Set<string>();
      function collect(value: unknown): void {
        if (typeof value === "string") {
          const parts = value.split("/");
          if (
            parts[0] === "." &&
            parts.length > 1 &&
            parts
              .slice(1)
              .every(
                (part) =>
                  part !== "" &&
                  part !== "." &&
                  part !== ".." &&
                  part !== "node_modules" &&
                  !part.includes("*") &&
                  !part.includes("\\"),
              )
          )
            paths.add(resolve(directory, value));
        } else if (Array.isArray(value)) {
          for (const entry of value) collect(entry);
        } else if (value !== null && typeof value === "object") {
          for (const entry of Object.values(value)) collect(entry);
        }
      }
      if (manifest !== null && typeof manifest === "object" && !Array.isArray(manifest))
        collect((manifest as Record<string, unknown>).exports);
      entries = paths;
      packages.set(directory, entries);
    }
    result = entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const parent = dirname(directory);
      result = parent === directory ? noExports : packageExports(parent);
    } else {
      result = noExports;
    }
  }
  directories.set(directory, result);
  return result;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Import from the owning module instead of re-exporting through internal indexes.",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const filename = context.filename;
    if (isAbsolute(filename) && packageExports(dirname(filename)).has(resolve(filename))) return {};
    const index = basename(context.filename.replaceAll("\\", "/"));

    function report(node: ESTree.Node, module: string): void {
      context.report({
        node,
        message: `${JSON.stringify(index)} re-exports ${JSON.stringify(module)}. Import directly from the owning module or use a public package subpath across packages.`,
      });
    }

    function importedModule(input: ESTree.Node): string | undefined {
      const node = unwrap(input);
      if (node?.type !== "Identifier") return undefined;
      const [definition] = variable(sourceCode, node)?.defs ?? [];
      const declaration = definition?.node;
      if (
        declaration?.type === "TSImportEqualsDeclaration" &&
        declaration.moduleReference.type === "TSExternalModuleReference"
      )
        return declaration.moduleReference.expression.value;
      if (definition?.type === "ImportBinding" && definition.parent?.type === "ImportDeclaration") {
        return definition.parent.source.value;
      }
      return undefined;
    }

    return {
      ExportAllDeclaration(node) {
        report(node.source, node.source.value);
      },
      ExportDefaultDeclaration(node) {
        const module = importedModule(node.declaration);
        if (module !== undefined) report(node.declaration, module);
      },
      TSExportAssignment(node) {
        const module = importedModule(node.expression);
        if (module !== undefined) report(node.expression, module);
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null) {
          report(node.source, node.source.value);
          return;
        }
        const reported = new Set<string>();
        for (const specifier of node.specifiers) {
          const { local: binding } = specifier;
          const module = importedModule(binding);
          if (module === undefined || reported.has(module)) continue;
          reported.add(module);
          report(specifier, module);
        }
      },
    };
  },
});
