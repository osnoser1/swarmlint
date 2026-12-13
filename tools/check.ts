import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { reportFailure, singleLine } from "./diagnostic.ts";
import { gitFiles, repositoryRoot } from "./git.ts";
import { syncPresets } from "./presets.ts";
import { checkPrivacyFiles, termsFromEnvironment } from "./privacy.ts";
import { readCatalog } from "./schema.ts";

const usage = "node tools/check.ts [--full] [--json] [--pr-body <file>]";
const categoryLimit = 10;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const { values } = parseArgs({
    args,
    options: {
      full: { type: "boolean" },
      json: { type: "boolean" },
      "pr-body": { type: "string" },
    },
  });
  const bodyPath = values["pr-body"];
  const root = repositoryRoot();
  const { errors, presets } = await readCatalog(root);
  const presetErrors = errors.length === 0 ? await syncPresets(root, presets, false) : [];
  const { terms } = await termsFromEnvironment();
  const files = await Promise.all(
    gitFiles(root).map(async (pathname) => ({
      pathname,
      contents: await readFile(path.join(root, pathname)),
    })),
  );
  if (bodyPath !== undefined && bodyPath !== "") {
    files.push({ pathname: bodyPath, contents: await readFile(bodyPath) });
  }

  const privacyErrors = checkPrivacyFiles(files, terms);
  const categories = [errors, presetErrors, privacyErrors];
  const count = categories.reduce((total, category) => total + category.length, 0);
  if (count === 0) {
    if (values.json === true) console.log(JSON.stringify({ check: "repository", severity: "ok" }));
    return;
  }

  const details = categories.flatMap((category) => {
    if (values.full === true || category.length <= categoryLimit) return category.map(singleLine);
    return [
      ...category.slice(0, categoryLimit).map(singleLine),
      `… ${category.length - categoryLimit} more (rerun with --full)`,
    ];
  });
  const next = nextAction({ count, presets: presetErrors.length, bodyPath });
  reportFailure(
    { check: "repository", problem: `${count} problem(s)`, next, details },
    values.json,
  );
}

function nextAction({
  count,
  presets,
  bodyPath,
}: {
  count: number;
  presets: number;
  bodyPath: string | undefined;
}): string {
  if (count === presets) return "pnpm presets:generate";
  if (bodyPath === undefined) return "node tools/check.ts --full";
  const quoted = bodyPath.replaceAll("'", "'\"'\"'");
  return `node tools/check.ts --full --pr-body='${quoted}'`;
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    reportFailure(
      { check: "repository", problem: String(error), next: `Use ${usage}` },
      process.argv.includes("--json"),
    );
  });
}
