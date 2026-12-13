import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { diagnostic } from "./diagnostic.ts";

const patterns: [string, RegExp][] = [
  [
    "absolute home path",
    new RegExp(
      String.raw`\/home\/[^/\s]+(?:\/|(?=\s|$))|\/Users\/[^/\s]+(?:\/|(?=\s|$))|[A-Za-z]:\\Users\\[^\\\s]+(?:\\|(?=\s|$))`,
      "gu",
    ),
  ],
  ["email address", /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu],
  [
    "private IPv4 address",
    /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.(?:\d{1,3}\.)\d{1,3}|192\.168\.(?:\d{1,3}\.)\d{1,3})\b/gu,
  ],
  [
    "private hostname",
    /(?<=\/\/)(?:[A-Z0-9-]+\.)+(?:local|internal|lan)(?![A-Z0-9_-])|(?<![A-Z0-9_.-]|(?<!\/)\/)(?:[A-Z0-9-]+\.)+(?:local|internal|lan)(?![A-Z0-9_-]|\.[A-Z0-9])/giu,
  ],
];

interface PrivacyFile {
  pathname: string;
  contents: Buffer;
}

export function checkPrivacyFiles(files: PrivacyFile[], privateTerms: string[] = []): string[] {
  const errors: string[] = [];
  for (const { pathname, contents } of files) {
    if (path.basename(pathname).toUpperCase() === "LICENSE" || contents.includes(0)) continue;
    for (const [index, line] of contents.toString("utf8").split(/\r?\n/u).entries()) {
      errors.push(...checkPrivacyLine(line, { pathname, line: index + 1 }, privateTerms));
    }
  }
  return errors;
}

function checkPrivacyLine(
  line: string,
  location: { pathname: string; line: number },
  privateTerms: string[],
): string[] {
  const errors: string[] = [];
  for (const [label, pattern] of patterns) {
    for (const [found] of line.matchAll(pattern)) {
      if (label === "email address" && isNoreplyAddress(found)) continue;
      errors.push(
        diagnostic(
          location,
          "privacy",
          label,
          "Replace it with an anonymized reference or a public-safe value.",
        ),
      );
    }
  }
  const lowerLine = line.toLocaleLowerCase();
  for (const term of privateTerms) {
    if (term !== "" && lowerLine.includes(term.toLocaleLowerCase())) {
      errors.push(
        diagnostic(
          location,
          "privacy",
          "private term",
          'Replace it with an anonymized reference ("a sibling repo").',
        ),
      );
    }
  }
  return errors;
}

function isNoreplyAddress(value: string): boolean {
  return /^noreply@/iu.test(value) || /^[^@\s]+@users\.noreply\.github\.com$/iu.test(value);
}

export async function termsFromEnvironment(): Promise<{ terms: string[]; skipped: boolean }> {
  const configured = process.env.SWARMREADY_PRIVATE_TERMS_FILE;
  const hasConfiguredFile = configured !== undefined && configured !== "";
  const candidate = hasConfiguredFile
    ? configured
    : path.join(homedir(), ".config/agent-orchestration/private-terms.txt");
  try {
    const terms = (await readFile(candidate, "utf8"))
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    return { terms, skipped: false };
  } catch (error) {
    if (hasConfiguredFile) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot read SWARMREADY_PRIVATE_TERMS_FILE: ${message}`);
    }
    return { terms: [], skipped: true };
  }
}
