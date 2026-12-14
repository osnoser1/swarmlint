import { diagnostic } from "../diagnostic.ts";

const headings = [
  "Agent failure it prevents",
  "Configuration",
  "Message contract",
  "Evidence",
  "Cost",
  "Exceptions",
];
const allowedHeadings = [...headings, "Bypass"];

interface Heading {
  title: string;
  index: number;
}

export function findHeadings(body: string[], includeBypassMistakes = false): Heading[] {
  const found: Heading[] = [];
  let fence: string | undefined;
  for (const [index, line] of body.entries()) {
    if (fence !== undefined) {
      const close = /^ {0,3}(`+|~+)\s*$/u.exec(line)?.[1];
      if (close?.startsWith(fence) === true) fence = undefined;
      continue;
    }

    const open = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (open !== undefined) {
      fence = open;
    } else if (includeBypassMistakes && /^### Bypass\s*$/u.test(line)) {
      found.push({ title: "### Bypass", index });
    } else if (line.startsWith("## ")) {
      found.push({ title: line.slice(3).trim(), index });
    }
  }
  return found;
}

export function validateSections(
  body: string[],
  { pathname, line: bodyLine }: { pathname: string; line: number },
  verdict: string | undefined,
): string[] {
  const errors: string[] = [];
  const found = findHeadings(body, true);
  for (const { title, index } of found) {
    if (title === "### Bypass") {
      errors.push(
        diagnostic(
          { pathname, line: bodyLine + index },
          "schema",
          "Bypass heading has the wrong level",
          "Use ## Bypass.",
        ),
      );
      continue;
    }
    if (!allowedHeadings.includes(title)) {
      errors.push(
        diagnostic(
          { pathname, line: bodyLine + index },
          "schema",
          `unexpected level-two heading ${title}`,
          `Use only these sections in order: ${allowedHeadings.join(", ")} (Bypass is optional).`,
        ),
      );
    }
  }

  for (const title of headings) {
    const entries = found.filter((heading) => heading.title === title);
    if (entries.length !== 1) {
      errors.push(
        diagnostic(
          { pathname, line: bodyLine + (entries[1]?.index ?? 0) },
          "schema",
          `section ${title} must appear exactly once`,
          `Add or keep one ## ${title} heading.`,
        ),
      );
    }
  }
  const bypass = found.filter(({ title }) => title === "Bypass");
  errors.push(...validateBypass(body, found, { pathname, line: bodyLine }));
  const expected = found
    .filter(({ title }) => allowedHeadings.includes(title))
    .map(({ title }) => title);
  const ordered = bypass.length > 0 ? [...headings, "Bypass"] : headings;
  if (expected.join("\0") !== ordered.join("\0")) {
    errors.push(
      diagnostic(
        { pathname, line: bodyLine + (found[0]?.index ?? 0) },
        "schema",
        "required sections are out of order",
        `Order the ## headings as: ${allowedHeadings.join(", ")} (Bypass is optional).`,
      ),
    );
  }
  if (verdict === "adopt" || verdict === "avoid") {
    errors.push(...validateEvidenceAndCost(body, found, { pathname, line: bodyLine }, verdict));
  }
  return errors;
}

function validateBypass(
  body: string[],
  found: Heading[],
  { pathname, line: bodyLine }: { pathname: string; line: number },
): string[] {
  const errors: string[] = [];
  const bypass = found.filter(({ title }) => title === "Bypass");
  if (bypass.length > 1) {
    errors.push(
      diagnostic(
        { pathname, line: bodyLine + (bypass[1]?.index ?? 0) },
        "schema",
        "section Bypass must appear at most once",
        "Keep at most one ## Bypass heading.",
      ),
    );
  }
  if (bypass.length === 1) {
    const section = bypass[0];
    if (section !== undefined) {
      const next = found.find((heading) => heading.index > section.index)?.index ?? body.length;
      if (
        body
          .slice(section.index + 1, next)
          .join("\n")
          .trim() === ""
      ) {
        errors.push(
          diagnostic(
            { pathname, line: bodyLine + section.index },
            "schema",
            "Bypass section must be non-empty",
            "Describe how to detect a bypass under ## Bypass.",
          ),
        );
      }
    }
  }
  return errors;
}

function validateEvidenceAndCost(
  body: string[],
  found: Heading[],
  { pathname, line: bodyLine }: { pathname: string; line: number },
  verdict: string,
): string[] {
  const errors: string[] = [];
  for (const title of ["Evidence", "Cost"]) {
    const section = found.find((heading) => heading.title === title);
    if (section === undefined) continue;
    const next = found.find((heading) => heading.index > section.index)?.index ?? body.length;
    const content = body
      .slice(section.index + 1, next)
      .join("\n")
      .trim();
    const location = { pathname, line: bodyLine + section.index };
    if (content === "") {
      errors.push(
        diagnostic(
          location,
          "schema",
          `${title} section must be non-empty for ${verdict}`,
          `Add measured ${title.toLowerCase()} details under ## ${title}.`,
        ),
      );
    } else if (title === "Evidence" && !hasEvidenceReference(content)) {
      errors.push(
        diagnostic(
          location,
          "schema",
          "Evidence must contain a link, PR/issue number, or commit hash",
          "Add an http(s) link, PR #<n>, #<n>, or commit <7+ hex chars> under ## Evidence.",
        ),
      );
    }
  }
  return errors;
}

function hasEvidenceReference(content: string): boolean {
  return (
    /https?:\/\/\S+/u.test(content) ||
    /(?:\bPR\s+)?#\d+\b/iu.test(content) ||
    /\bcommit\s+[0-9a-f]{7,}\b/iu.test(content)
  );
}
