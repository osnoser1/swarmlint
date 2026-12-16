import type { readMarkdown } from "./markdown.ts";

export const worktreeCaseCatalogPath = "docs/worktree-lifecycle-cases.md";

const caseHeading = /^(#{1,6}) WL-/u;
const caseSlug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const caseAnchor = /^<a name="(wl-[a-z][a-z0-9]*(?:-[a-z0-9]+)*)"><\/a>$/u;
const proseCaseId = /(?<![\w-])WL-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?![\w]|-[\da-z])/gu;
const url = /https?:\/\/[^\s<>()]+/giu;

export function worktreeCaseProblem(pathname: string, line: number, problem: string): string {
  return `${pathname}:${line}: swarmready-check(worktree-case): ${problem}`;
}

function parseHeading(line: string) {
  const [, level, slug = "", title = ""] =
    /^(#{1,6}) WL-([^ \t]*)(?:[ \t]+(.*))?$/u.exec(line) ?? [];
  if (level === undefined) return undefined;
  const trimmed = title.trim();
  return { level, slug, title: /^#+$/u.test(trimmed) ? "" : trimmed };
}

function anchorLine(anchor: string): string {
  return `<a name="${anchor}"></a>`;
}

function caseBlock(anchor: string): string {
  return `'${anchorLine(anchor)}' and a blank line above '### WL-${anchor.slice(3)} <title>'.`;
}

export function isWorktreeCaseFragment(fragment: string): boolean {
  return /^wl-/iu.test(fragment);
}

export function worktreeCaseLinkFix(
  fragment: string,
  anchors: ReadonlyMap<string, number>,
): string | undefined {
  if (anchors.has(fragment)) return undefined;
  const lowercase = fragment.toLowerCase();
  if (anchors.has(lowercase)) return `Use #${lowercase} (case anchors are lowercase).`;
  let explicit: string | undefined;
  for (const anchor of anchors.keys()) {
    if (
      lowercase.startsWith(anchor + "-") &&
      (explicit === undefined || anchor.length > explicit.length)
    )
      explicit = anchor;
  }
  if (explicit !== undefined) return `Use the explicit anchor #${explicit}.`;
  const expected = caseSlug.test(lowercase.slice(3)) ? lowercase : "wl-<case-slug>";
  return `Link to a case with an explicit lowercase anchor, or add ${caseBlock(expected)}`;
}

export function inspectWorktreeCases(
  pathname: string,
  contents: string,
  document: ReturnType<typeof readMarkdown>,
): { anchors: Map<string, number>; ids: Set<string>; errors: string[] } {
  const lines = contents.split(/\r?\n/u);
  const visible = new Set(
    document.prose.filter(({ value, line }) => lines[line - 1] === value).map(({ line }) => line),
  );
  const anchors = new Map<string, number>();
  const ids = new Set<string>();
  const errors: string[] = [];

  for (const { line, marker, end } of document.fences) {
    for (let number = line + 1; number + 2 < (end ?? lines.length + 1); number++) {
      const anchor = caseAnchor.exec(lines[number - 1] ?? "")?.[1];
      const heading = parseHeading(lines[number + 1] ?? "");
      if (
        anchor === undefined ||
        lines[number] !== "" ||
        heading?.slug !== anchor.slice(3) ||
        heading.title === ""
      )
        continue;
      errors.push(
        worktreeCaseProblem(
          pathname,
          line,
          `this code block contains case WL-${heading.slug} at line ${number}. Close it with '${marker}' before line ${number}.`,
        ),
      );
      break;
    }
  }

  for (const { value, line } of document.prose) {
    if (!visible.has(line)) continue;
    const heading = parseHeading(value);
    if (heading !== undefined) {
      const { level, slug, title } = heading;
      if (!caseSlug.test(slug) || title === "") {
        const normalized = slug.toLowerCase().replaceAll("_", "-");
        const expected = caseSlug.test(normalized) ? normalized : "<case-slug>";
        const anchor = anchorLine(`wl-${expected}`);
        errors.push(
          worktreeCaseProblem(
            pathname,
            line,
            `expected '${level} WL-${expected} ${title || "<title>"}' with '${anchor}' and a blank line above it.`,
          ),
        );
        continue;
      }
      ids.add(slug);
      const expected = anchorLine(`wl-${slug}`);
      if (!visible.has(line - 2) || lines[line - 3] !== expected || lines[line - 2] !== "") {
        errors.push(
          worktreeCaseProblem(
            pathname,
            line,
            `expected '${expected}' followed by a blank line above this heading.`,
          ),
        );
        continue;
      }
      const first = anchors.get(`wl-${slug}`);
      if (first === undefined) anchors.set(`wl-${slug}`, line - 2);
      else
        errors.push(
          worktreeCaseProblem(
            pathname,
            line - 2,
            `duplicate anchor wl-${slug} (first at line ${first}). Give the new case its own slug and update its links.`,
          ),
        );
      continue;
    }

    const anchor = caseAnchor.exec(value)?.[1];
    if (anchor === undefined) continue;
    const next = [line + 1, line + 2].some(
      (number) => visible.has(number) && caseHeading.test(lines[number - 1] ?? ""),
    );
    if (!next)
      errors.push(
        worktreeCaseProblem(
          pathname,
          line,
          `orphan anchor ${anchor}. Add a blank line followed by '### WL-${anchor.slice(3)} <title>' immediately below it.`,
        ),
      );
  }
  return { anchors, ids, errors };
}

export function checkWorktreeCaseProse(
  pathname: string,
  document: ReturnType<typeof readMarkdown>,
  ids: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  for (const { value, line } of document.prose) {
    if (caseHeading.test(value)) continue;
    const text = value.replaceAll(url, "");
    for (const [, slug = ""] of text.matchAll(proseCaseId)) {
      if (!ids.has(slug))
        errors.push(
          worktreeCaseProblem(
            pathname,
            line,
            `unknown case WL-${slug}. Use an existing case ID or add ${caseBlock(`wl-${slug}`)}`,
          ),
        );
    }
  }
  return errors;
}
