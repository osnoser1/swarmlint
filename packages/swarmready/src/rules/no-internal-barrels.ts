import { basename } from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

import { unwrap } from "./process/kill.ts";
import { variable } from "./test-determinism/ast.ts";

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
