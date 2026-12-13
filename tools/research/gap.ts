import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { normalizeRuleId } from "../../packages/swarmready/src/rule-id.ts";
import { repositoryRoot } from "../git.ts";
import { parseFrontmatter } from "../schema/frontmatter.ts";
import { git } from "./git.ts";
import { array, cell, object, parseJson, privateOutput, readText, required, runCli } from "./io.ts";

interface CatalogRule {
  id: string;
  kind: string;
  verdict: string;
  status?: string;
}

function catalog(root: string, commit?: string): CatalogRule[] {
  const ruleFiles =
    commit === undefined
      ? readdirSync(path.join(root, "rules"), { recursive: true, encoding: "utf8" }).map((file) =>
          path.join("rules", file),
        )
      : git(root, "ls-tree", "-rz", "--name-only", commit, "--", "rules").split("\0");
  return ruleFiles
    .filter((file) => file.endsWith(".md") && !path.basename(file).startsWith("_"))
    .sort()
    .map((file) => {
      const content =
        commit === undefined
          ? readText(path.join(root, file))
          : git(root, "show", `${commit}:${file}`);
      return readRule(content, file);
    });
}

function readRule(content: string, file: string): CatalogRule {
  const errors: string[] = [];
  const fields = parseFrontmatter(content, file, errors)?.fields;
  const id = fields?.get("id")?.value;
  const kind = fields?.get("kind")?.value;
  const verdict = fields?.get("verdict")?.value;
  if (id === undefined || kind === undefined || verdict === undefined || errors.length > 0) {
    throw new Error(
      `${file} has invalid catalog metadata. Run pnpm check and fix the rule frontmatter.`,
    );
  }
  const status = fields?.get("status")?.value;
  return status === undefined ? { id, kind, verdict } : { id, kind, verdict, status };
}

export function gap(root: string, findings: string[], commit?: string): string {
  const rules = catalog(root, commit);
  const known = new Set(rules.map((rule) => rule.id));
  const adopted = rules.filter(
    (rule) => rule.kind === "lint" && rule.verdict === "adopt" && rule.status !== "planned",
  );
  const planned = rules.filter((rule) => rule.status === "planned");
  const sections = findings.map((file) => renderFindings(file, known, adopted));
  return [
    "# Catalog gap",
    "",
    ...(commit === undefined ? [] : [`Catalog commit: ${commit}`, ""]),
    "Consumer comparisons use explicit inventory settings. Rules enabled by categories, defaults, or inherited presets require manual review. The unused-directive check is included when inventory can read its explicit configuration.",
    "",
    ...sections,
    "## Planned rules",
    "",
    ...list(planned.map((rule) => rule.id)),
    "",
  ].join("\n");
}

function renderFindings(file: string, known: Set<string>, adopted: CatalogRule[]): string {
  const data = object(parseJson(readText(file), file));
  if (Array.isArray(data.repositories)) {
    return data.repositories
      .map((entry: unknown) => consumer(object(entry), known, adopted))
      .join("\n");
  }
  if (Array.isArray(data.rules)) {
    const rows = data.rules.map((entry: unknown) => {
      const { id, count, options } = object(entry);
      if (typeof id !== "string" || typeof count !== "number") {
        throw new Error(
          `Invalid measurement in ${file}. Regenerate it with pnpm research:measure.`,
        );
      }
      const candidate = options === undefined ? id : `${id} ${JSON.stringify(options)}`;
      return `| ${cell(candidate)} | ${count} | ${known.has(normalizeRuleId(id)) ? "present" : "absent"} |`;
    });
    const name = typeof data.repo === "string" ? cell(data.repo) : cell(path.basename(file));
    return [
      `## Measurements for ${name}`,
      "",
      "| Candidate | Diagnostics | Catalog |",
      "| --- | ---: | --- |",
      ...rows,
      "",
    ].join("\n");
  }
  throw new Error(
    `Unknown findings format in ${file}. Pass JSON from pnpm research:inventory or pnpm research:measure.`,
  );
}

function consumer(
  data: Record<string, unknown>,
  known: Set<string>,
  adopted: CatalogRule[],
): string {
  const repo = data.repo;
  if (typeof repo !== "string" || !Array.isArray(data.enabledRules)) {
    throw new Error("Invalid consumer findings. Regenerate them with pnpm research:inventory.");
  }
  const enabled = new Set(
    array(data.enabledRules)
      .filter((value) => typeof value === "string")
      .map(normalizeRuleId),
  );
  return [
    `## ${cell(repo)}`,
    "",
    "### Enabled in the consumer and absent from the catalog",
    "",
    ...list([...enabled].filter((id) => !known.has(id)).sort()),
    "",
    "### Adopted lint rules absent from the consumer inventory",
    "",
    ...list(
      adopted
        .map((rule) => rule.id)
        .filter((id) => !enabled.has(id))
        .sort(),
    ),
    "",
  ].join("\n");
}

function list(ids: string[]): string[] {
  return ids.length === 0 ? ["- None."] : ids.map((id) => `- ${id}`);
}

const usage =
  "pnpm --silent research:gap --findings <file> [--findings <file>] [--catalog-commit <sha>] [--out <file>]";

function main(): void {
  const { values } = parseArgs({
    options: {
      findings: { type: "string", multiple: true },
      "catalog-commit": { type: "string" },
      out: { type: "string" },
    },
  });
  const inputs = values.findings ?? [];
  required(inputs[0], "--findings");
  const out = privateOutput(values.out);
  const root = repositoryRoot();
  const ref = values["catalog-commit"];
  const commit =
    ref === undefined
      ? undefined
      : git(root, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
  const report = gap(root, inputs, commit);
  if (out === undefined) process.stdout.write(report);
  else writeFileSync(out, report, { flag: "wx" });
}

if (import.meta.main) runCli(main, usage);
