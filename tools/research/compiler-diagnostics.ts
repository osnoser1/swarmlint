import { existsSync } from "node:fs";
import path from "node:path";

import { API, DiagnosticCategory, sortAndDeduplicateDiagnostics } from "tsrs/sync";
import type { Diagnostic, RawCompilerOptions } from "tsrs/sync";

import { object } from "./io.ts";

function configPath(cwd: string, root: string): string {
  for (let directory = cwd; ; directory = path.dirname(directory)) {
    const file = path.join(directory, "tsconfig.json");
    if (existsSync(file)) return file;
    if (directory === root || path.dirname(directory) === directory) {
      throw new Error(
        "Cannot find tsconfig.json. Use --config in the compiler project's directory.",
      );
    }
  }
}

function checkErrors(items: readonly Diagnostic[]): void {
  const errors = items.filter(({ category }) => category === DiagnosticCategory.Error);
  if (errors.length > 0) {
    throw new Error(errors.map(({ code, text }) => `TS${code}: ${text}`).join(" "));
  }
}

// These options also affect which files tsrs selects from tsconfig include/exclude.
function fileSelection(options: RawCompilerOptions): Record<string, unknown> {
  return Object.fromEntries(
    ["allowJs", "checkJs", "resolveJsonModule", "outDir", "declarationDir"].flatMap((key) => {
      const values = object(options);
      return Object.hasOwn(values, key) ? [[key, values[key]]] : [];
    }),
  );
}

function compilerDiagnosticCount(root: string, args: string[]): number {
  const cwd = process.cwd();
  const api = new API({ cwd, tsserverPath: "tsrs" });
  try {
    const cli = api.parseCommandLine([...args, "--noEmit"]);
    checkErrors(cli.errors);
    const file = configPath(cwd, root);
    const overrides = fileSelection(cli.options);
    const config =
      Object.keys(overrides).length === 0
        ? api.parseConfigFile(file)
        : parseWithOverrides(api, file, overrides);
    checkErrors(config.errors);
    const options = { ...config.options, ...cli.options };
    const program = api.createProgram(config.fileNames, options, {
      projectReferences: config.projectReferences,
    });
    const diagnostics = sortAndDeduplicateDiagnostics([
      ...program.getProgramDiagnostics(),
      ...program.getSyntacticDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...program.getSemanticDiagnostics(),
      ...(options.declaration === true || options.composite === true
        ? program.getDeclarationDiagnostics()
        : []),
    ]);
    return diagnostics.filter(({ category }) => category === DiagnosticCategory.Error).length;
  } finally {
    api.close();
  }
}

function parseWithOverrides(api: API, file: string, overrides: Record<string, unknown>) {
  const read = api.readConfigFile(file);
  if (read.error !== undefined) checkErrors([read.error]);
  const config = object(read.config);
  return api.parseJsonConfigFileContent(
    { ...config, compilerOptions: { ...object(config.compilerOptions), ...overrides } },
    { configFileName: file },
  );
}

try {
  console.log(
    JSON.stringify({
      count: compilerDiagnosticCount(path.resolve(process.argv[2] ?? ""), process.argv.slice(3)),
    }),
  );
} catch (error) {
  console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
}
