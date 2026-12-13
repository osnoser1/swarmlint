import { gitFiles, repositoryRoot } from "../git.ts";

const allowedJavaScript: ReadonlyMap<string, string> = new Map();

export function checkJavaScript(files: string[], allowlist = allowedJavaScript): string[] {
  return files
    .filter((file) => /\.(?:js|mjs|cjs)$/u.test(file) && (allowlist.get(file)?.trim() ?? "") === "")
    .map(
      (file) =>
        `${file}:1: swarmready-lint(js-allowlist): JavaScript source. Convert it to .ts or add an entry with a reason in tools/lint-checks/js-allowlist.ts.`,
    );
}

if (import.meta.main) {
  const files = gitFiles(repositoryRoot(), [
    "--cached",
    "--others",
    "--exclude-standard",
    "--deduplicate",
  ]);
  const errors = checkJavaScript(files);
  for (const error of errors) console.error(error);
  if (errors.length > 0) process.exitCode = 1;
}
