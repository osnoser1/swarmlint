import { presetIncludes } from "./presets.ts";
import type { CatalogEntry, readCatalog } from "./schema.ts";

type Presets = Awaited<ReturnType<typeof readCatalog>>["presets"];
const rulesUrlBase = "https://github.com/swarm-ax/swarmready/blob/";

function rulesUrl(version: string): string {
  return `${rulesUrlBase}v${version}/`;
}

function cell(value: string): string {
  return value
    .replaceAll(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replaceAll(/\s+/gu, " ")
    .replaceAll("|", "\\|")
    .trim();
}

function summary(value: string): string {
  const clean = cell(value);
  const first =
    new Intl.Segmenter("en", { granularity: "sentence" })
      .segment(clean)
      [Symbol.iterator]()
      .next()
      .value?.segment.trim() ?? "";
  if (first.length <= 160) return first;
  return `${first.slice(0, 156).replace(/\s+\S*$/u, "")}…`;
}

function application(entry: CatalogEntry, presets: Presets, baseUrl: string): string {
  const link = `[see entry](${baseUrl}${entry.pathname}#configuration)`;
  if (entry.kind !== "lint" || entry.status === "planned") return link;
  if (entry.verdict !== "adopt" && entry.verdict !== "strict") return link;
  const preset = presets.find(({ id }) => id === entry.id)?.preset;
  if (preset === undefined) return `Local configuration; ${link}`;
  if (entry.verdict === "strict") {
    return presetIncludes(preset.scopes, false) ? "strict preset" : `Local configuration; ${link}`;
  }
  const base = presetIncludes(preset.scopes, false);
  const node = presetIncludes(preset.scopes, true);
  if (base && node) return "base and node-cli presets";
  if (node) return "node-cli preset";
  if (base) return "base preset";
  return `Local configuration; ${link}`;
}

export function renderCatalog(entries: CatalogEntry[], presets: Presets, version: string): string {
  const baseUrl = rulesUrl(version);
  const lines = [
    "# Guardrail catalog",
    "",
    "<!-- Generated during package build from rules/. -->",
    "",
    "Entries describe their verdict, whether they block, and where they apply. Planned entries are not yet implemented.",
    "",
  ];
  for (const kind of ["lint", "check", "template", "ci"]) {
    lines.push(
      `## ${kind}`,
      "",
      "| Entry | Verdict | Blocking | Applies to | Summary | How to apply |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    const sorted = entries
      .filter((item) => item.kind === kind)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const entry of sorted) {
      const verdict =
        entry.status === undefined ? entry.verdict : `${entry.verdict} (${entry.status})`;
      lines.push(
        `| [${entry.id}](${baseUrl}${entry.pathname}) | ${cell(verdict)} | ${cell(entry.blocking)} | ${cell(entry.appliesTo)} | ${summary(entry.summary)} | ${application(entry, presets, baseUrl)} |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
