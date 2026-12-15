import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { diagnostic } from "./diagnostic.ts";
import { parseFrontmatter, validateFields } from "./schema/frontmatter.ts";
import { readOxlint } from "./schema/oxlint.ts";
import { findHeadings, validateSections } from "./schema/sections.ts";

interface RuleResult {
  preset?: { scopes: string[]; fragment: NonNullable<ReturnType<typeof readOxlint>> };
  index?: CatalogEntry | undefined;
  errors: string[];
  id: string | null | undefined;
}

export interface CatalogEntry {
  id: string;
  pathname: string;
  kind: string;
  verdict: string;
  blocking: string;
  appliesTo: string;
  status: string | undefined;
  summary: string;
}

function indexEntry(
  parsed: NonNullable<ReturnType<typeof parseFrontmatter>>,
  pathname: string,
): CatalogEntry | undefined {
  const { fields, body } = parsed;
  const id = fields.get("id")?.value;
  if (id === undefined) return undefined;
  const section = findHeadings(body).find(({ title }) => title === "Agent failure it prevents");
  const summary =
    body
      .slice((section?.index ?? -1) + 1)
      .join("\n")
      .trim()
      .split(/\n\s*\n/u)[0] ?? "";
  return {
    id,
    pathname,
    kind: fields.get("kind")?.value ?? "",
    verdict: fields.get("verdict")?.value ?? "",
    blocking: fields.get("blocking")?.value ?? "",
    appliesTo: fields.get("applies-to")?.value ?? "",
    status: fields.get("status")?.value,
    summary,
  };
}

export function validateRule(text: string, pathname: string): RuleResult {
  const errors: string[] = [];
  const match = /^rules\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/u.exec(
    pathname,
  );
  if (match === null) {
    errors.push(
      diagnostic(
        { pathname, line: 1 },
        "schema",
        "rule path must be rules/<tool>/<rule-name>.md using lowercase kebab-case",
        "Move it to rules/<tool>/<rule-name>.md with lowercase kebab-case segments.",
      ),
    );
  }
  const parsed = parseFrontmatter(text, pathname, errors);
  if (parsed === null) return { errors, id: null };

  const { fields, body, bodyLine } = parsed;
  const id = fields.get("id")?.value;
  const entry = indexEntry(parsed, pathname);
  const expectedId = match === null ? undefined : `${match[1]}/${match[2]}`;
  errors.push(...validateFields(fields, pathname, expectedId));
  errors.push(
    ...validateSections(body, { pathname, line: bodyLine }, fields.get("verdict")?.value),
  );
  const scopes = (fields.get("applies-to")?.value ?? "")
    .slice(1, -1)
    .split(",")
    .map((scope) => scope.trim());
  if (
    fields.get("kind")?.value !== "lint" ||
    !["adopt", "strict"].includes(fields.get("verdict")?.value ?? "") ||
    fields.get("status")?.value === "planned" ||
    scopes.includes("project-specific") ||
    id === undefined ||
    id !== expectedId
  )
    return { errors, id, index: entry };
  const headings = findHeadings(body);
  const config = headings.find(({ title }) => title === "Configuration");
  if (config === undefined) return { errors, id, index: entry };
  const next = headings.find(({ index }) => index > config.index)?.index;
  const fragment = readOxlint(
    body.slice(config.index + 1, next),
    { pathname, line: bodyLine + config.index },
    id,
    errors,
  );
  return fragment === undefined
    ? { errors, id, index: entry }
    : { errors, id, index: entry, preset: { scopes, fragment } };
}

async function ruleFiles(rulesRoot: string, dir = rulesRoot): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT" && dir === rulesRoot) {
      throw new Error(`rules/ directory is missing from ${path.dirname(rulesRoot)}`);
    }
    throw error;
  }

  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await ruleFiles(rulesRoot, full)));
    else if (
      entry.isFile() &&
      entry.name.endsWith(".md") &&
      full !== path.join(rulesRoot, "_template.md")
    )
      files.push(full);
  }
  return files.sort();
}

interface Catalog {
  errors: string[];
  entries: CatalogEntry[];
  presets: { id: string; verdict: string; preset: NonNullable<RuleResult["preset"]> }[];
}

export async function readCatalog(root: string): Promise<Catalog> {
  const errors: string[] = [];
  const ids = new Map<string, string>();
  const presets: Catalog["presets"] = [];
  const entries: CatalogEntry[] = [];
  for (const file of await ruleFiles(path.join(root, "rules"))) {
    const pathname = path.relative(root, file).split(path.sep).join("/");
    const result = validateRule(await readFile(file, "utf8"), pathname);
    errors.push(...result.errors);
    if (result.id === undefined || result.id === null || result.id === "") continue;
    const previous = ids.get(result.id);
    if (previous !== undefined) {
      errors.push(
        diagnostic(
          { pathname, line: 1 },
          "schema",
          `duplicate rule id ${result.id}`,
          `Give this rule a unique id; ${previous} already uses it.`,
        ),
      );
    } else {
      ids.set(result.id, pathname);
      if (result.index !== undefined) entries.push(result.index);
      if (result.preset !== undefined)
        presets.push({
          id: result.id,
          verdict: result.index?.verdict ?? "",
          preset: result.preset,
        });
    }
  }
  return { errors, presets, entries };
}

export async function checkSchema(root = process.cwd()): Promise<string[]> {
  return (await readCatalog(root)).errors;
}
