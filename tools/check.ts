import { readFile } from "node:fs/promises";
import path from "node:path";

import { gitFiles, repositoryRoot } from "./git.ts";
import { syncPresets } from "./presets.ts";
import { checkPrivacyFiles, termsFromEnvironment } from "./privacy.ts";
import { readCatalog } from "./schema.ts";

async function main(): Promise<void> {
  const [option, bodyPath, ...extra] = process.argv.slice(2);
  if (
    option !== undefined &&
    (option !== "--pr-body" || bodyPath === undefined || extra.length > 0)
  ) {
    throw new Error("usage: node tools/check.ts [--pr-body <file>]");
  }

  const root = repositoryRoot();
  const { errors, presets } = await readCatalog(root);
  if (errors.length === 0) errors.push(...(await syncPresets(root, presets, false)));
  const { terms, skipped } = await termsFromEnvironment();
  const files = await Promise.all(
    gitFiles(root).map(async (pathname) => ({
      pathname,
      contents: await readFile(path.join(root, pathname)),
    })),
  );
  errors.push(...checkPrivacyFiles(files, terms));
  if (bodyPath !== undefined && bodyPath !== "") {
    errors.push(
      ...checkPrivacyFiles([{ pathname: bodyPath, contents: await readFile(bodyPath) }], terms),
    );
  }
  for (const error of errors) console.error(error);
  if (skipped) console.log("swarmready-check: private-term scan skipped (no terms file found).");
  console.log(
    `swarmready-check: ${errors.length > 0 ? `${errors.length} problem(s)` : "all checks passed"}.`,
  );
  process.exitCode = errors.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(`swarmready-check: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
