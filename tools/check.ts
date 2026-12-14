import { readFile } from "node:fs/promises";
import path from "node:path";

import { parseOptions, printReport, reportCliError, singleLine } from "./diagnostic.ts";
import { gitFiles, repositoryRoot } from "./git.ts";
import { checkPrBody } from "./pr-body.ts";
import { syncPresets } from "./presets.ts";
import { checkPrivacyFiles, termsFromEnvironment } from "./privacy.ts";
import { readCatalog } from "./schema.ts";

const usage = "node tools/check.ts [--full] [--json] [--pr-body <file>] [--pr-sections <file>]";
const categoryLimit = 10;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const { values } = parseOptions(
    {
      args,
      options: {
        full: { type: "boolean" },
        json: { type: "boolean" },
        "pr-body": { type: "string" },
        "pr-sections": { type: "string" },
      },
    },
    usage,
  );
  const bodyPath = values["pr-body"];
  const sectionsPath = values["pr-sections"];
  const body = bodyPath === undefined ? undefined : await readBody("pr-body", bodyPath);
  if (sectionsPath !== undefined) {
    const sections =
      sectionsPath === bodyPath && body !== undefined
        ? body
        : await readBody("pr-sections", sectionsPath);
    for (const advisory of checkPrBody(sections.pathname, sections.contents.toString("utf8"))) {
      console.error(singleLine(advisory));
    }
  }
  const root = repositoryRoot();
  const { errors, presets } = await readCatalog(root);
  const presetErrors = errors.length === 0 ? await syncPresets(root, presets, false) : [];
  const { terms, skipped } = await termsFromEnvironment();
  const files = await Promise.all(
    gitFiles(root).map(async (pathname) => ({
      pathname,
      contents: await readFile(path.join(root, pathname)),
    })),
  );
  if (body !== undefined) files.push(body);
  if (skipped)
    console.error("swarmready-check(privacy): private-term scan skipped (no terms file found).");

  const privacyErrors = checkPrivacyFiles(files, terms);
  const categories = [errors, presetErrors, privacyErrors];
  const count = categories.reduce((total, category) => total + category.length, 0);
  if (count === 0) {
    if (values.json === true) console.log(JSON.stringify({ check: "repository", severity: "ok" }));
    return;
  }

  const details = categories.flatMap((category) =>
    (values.full === true ? category : category.slice(0, categoryLimit)).map(singleLine),
  );
  const truncated = count - details.length;
  const next = nextAction(truncated, count === presetErrors.length, bodyPath);
  printReport(
    {
      check: "repository",
      severity: "error",
      problem: `${count} problem(s)`,
      details,
      truncated,
      ...(next === undefined ? {} : { next }),
    },
    values.json === true,
  );
  process.exitCode = 1;
}

async function readBody(option: "pr-body" | "pr-sections", pathname: string) {
  if (pathname === "") throw new Error(`Empty path for --${option}. Usage: ${usage}`);
  try {
    return { pathname, contents: await readFile(pathname) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Missing file for --${option}: ${pathname}. Usage: ${usage}`);
    }
    throw error;
  }
}

function nextAction(truncated: number, onlyPresets: boolean, bodyPath: string | undefined) {
  if (truncated === 0) return onlyPresets ? "pnpm presets:generate" : undefined;
  if (bodyPath === undefined) return "node tools/check.ts --full";
  if (/[\r\n]/u.test(bodyPath)) return undefined;
  const quoted = bodyPath.replaceAll("'", "'\"'\"'");
  return `node tools/check.ts --full --pr-body='${quoted}'`;
}

if (import.meta.main) {
  await main().catch((error: unknown) => reportCliError("repository", error));
}
