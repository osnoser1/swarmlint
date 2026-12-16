import { lstat, readFile, readdir, readlink } from "node:fs/promises";
import path from "node:path";

import { parseOptions, printReport, reportCliError, singleLine } from "./diagnostic.ts";
import { gitFiles, repositoryRoot } from "./git.ts";
import { checkPrBody } from "./pr-body.ts";
import { syncPresets } from "./presets.ts";
import { checkPrivacyFiles, termsFromEnvironment } from "./privacy.ts";
import { readCatalog } from "./schema.ts";
import { checkPolicyCatalog } from "./schema/policy.ts";
import { checkTrackedPaths } from "./schema/privacy-paths.ts";

const usage = "node tools/check.ts [--full] [--json] [--pr-body <file>] [--pr-sections <file>]";
const categoryLimit = 10;
const worktreeCaseCatalogPath = "docs/worktree-lifecycle-cases.md";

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
  const { errors: privacyErrors, skipped } = await checkRepositoryPrivacy(
    root,
    body === undefined ? [] : [body],
  );
  if (skipped)
    console.error("swarmready-check(privacy): private-term scan skipped (no terms file found).");
  const manifest = JSON.parse(
    await readFile(path.join(root, "packages/swarmready/package.json"), "utf8"),
  ) as { version: string };
  const documentationErrors = await checkDocumentation(root, manifest.version);
  const policyErrors = await checkPolicyCatalog(root);
  const categories = [errors, presetErrors, privacyErrors, documentationErrors, policyErrors];
  const count = categories.reduce((total, category) => total + category.length, 0);
  if (count === 0) {
    if (values.json === true) console.log(JSON.stringify({ check: "repository", severity: "ok" }));
    return;
  }

  const singleError = errors[0] ?? presetErrors[0] ?? documentationErrors[0];
  if (count === 1 && singleError !== undefined && values.json !== true) {
    console.error(singleLine(singleError));
    process.exitCode = 1;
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

export async function checkRepositoryPrivacy(
  root: string,
  extraFiles: { pathname: string; contents: Buffer }[] = [],
): Promise<{ errors: string[]; skipped: boolean }> {
  const { terms, skipped } = await termsFromEnvironment();
  const trackedPaths = gitFiles(root);
  const files: { pathname: string; contents: Buffer }[] = [
    ...(await Promise.all(trackedPaths.map((pathname) => readTracked(root, pathname)))).filter(
      (file) => file !== undefined,
    ),
    ...extraFiles,
  ];
  return {
    errors: [...checkTrackedPaths(trackedPaths, terms), ...checkPrivacyFiles(files, terms)],
    skipped,
  };
}

async function readTracked(root: string, pathname: string) {
  const file = path.join(root, pathname);
  try {
    const contents = (await lstat(file)).isSymbolicLink()
      ? Buffer.from(await readlink(file))
      : await readFile(file);
    return { pathname, contents };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

async function checkDocumentation(root: string, version: string): Promise<string[]> {
  const docPaths = (await readdir(path.join(root, "docs")))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/${name}`);
  docPaths.push("packages/swarmready/README.md");
  const files = await Promise.all(
    docPaths
      .sort()
      .map(async (pathname) => ({ pathname, contents: await readFile(path.join(root, pathname)) })),
  );
  const catalog = files.find(({ pathname }) => pathname === worktreeCaseCatalogPath);
  const contents =
    catalog?.contents.toString("utf8") ??
    (await readFile(path.join(root, worktreeCaseCatalogPath), "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      },
    ));
  const errors = checkDocVersions(files, version);
  if (contents === undefined) {
    errors.push(
      worktreeCaseProblem(
        worktreeCaseCatalogPath,
        1,
        "missing catalog. Update worktreeCaseCatalogPath in tools/check.ts to the new catalog path, or restore the catalog here.",
      ),
    );
    return errors;
  }
  const otherPaths = await Promise.all(
    ["docs", "rules", "research"].map(async (dir) => {
      const entries = await readdir(path.join(root, dir), {
        recursive: true,
        withFileTypes: true,
      }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      });
      return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) =>
          path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
        );
    }),
  );
  const readDocs = new Map(files.map(({ pathname, contents }) => [pathname, contents]));
  const otherDocs = await Promise.all(
    otherPaths
      .flat()
      .filter((pathname) => pathname !== worktreeCaseCatalogPath)
      .sort()
      .map(async (pathname) => ({
        pathname,
        contents: (readDocs.get(pathname) ?? (await readFile(path.join(root, pathname)))).toString(
          "utf8",
        ),
      })),
  );
  return [...errors, ...checkWorktreeCaseAnchors(worktreeCaseCatalogPath, contents, otherDocs)];
}

const caseHeading = /^(#{1,6}) WL-/u;
const caseSlug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const caseAnchor = /^<a name="(wl-[a-z][a-z0-9]*(?:-[a-z0-9]+)*)"><\/a>$/u;
const proseCaseId = /(?<![\w-])WL-([a-zA-Z0-9][\w-]*)/gu;
const fenceMarker = /^ {0,3}(`{3,}|~{3,})/u;

// A destination stops at brackets so an incomplete link cannot consume the next link.
const caseDestination =
  /([^\s()[\]#<>]*)#(wl-[^\s()[\]<>]+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*/u;
const inlineCaseLink = new RegExp(
  /\]\([ \t]*/u.source + caseDestination.source + /\)/u.source,
  "giu",
);
const referenceCaseLink = new RegExp(
  /^ {0,3}\[[^[\]]+\]:[ \t]*/u.source + caseDestination.source + "$",
  "iu",
);

function worktreeCaseProblem(pathname: string, line: number, problem: string): string {
  return `${pathname}:${line}: swarmready-check(worktree-case): ${problem}`;
}

function markdownLines(contents: string): (string | undefined)[] {
  let fence: string | undefined;
  return contents.split(/\r?\n/u).map((line) => {
    const marker = fenceMarker.exec(line)?.[1];
    if (fence !== undefined) {
      if (marker?.startsWith(fence) === true && line.trim() === marker) fence = undefined;
      return undefined;
    }
    fence = marker;
    return marker === undefined ? line : undefined;
  });
}

function worktreeHeadingSlug(line: string): string | undefined {
  const [, slug = "", title = ""] = /^#{1,6} WL-(\S+)[ \t]+(\S.*)$/u.exec(line) ?? [];
  return caseSlug.test(slug) && !/^#+[ \t]*$/u.test(title) ? slug : undefined;
}

function anchorLine(anchor: string): string {
  return `<a name="${anchor}"></a>`;
}

function caseBlock(anchor: string): string {
  return `'${anchorLine(anchor)}' and a blank line above '### WL-${anchor.slice(3)} <title>'.`;
}

interface CaseDocument {
  pathname: string;
  contents: string;
}

export function checkWorktreeCaseAnchors(
  pathname: string,
  contents: string,
  otherDocs: CaseDocument[] = [],
): string[] {
  const lines = markdownLines(contents);
  const anchors = new Map<string, number>();
  const caseIds = new Set<string>();
  const errors: string[] = [];

  for (const [index, line] of lines.entries()) {
    if (line === undefined) continue;
    const prefix = (problem: string) => worktreeCaseProblem(pathname, index + 1, problem);
    const heading = caseHeading.exec(line)?.[1];
    if (heading !== undefined) {
      const slug = worktreeHeadingSlug(line);
      if (slug === undefined) {
        errors.push(
          prefix(`expected '${heading} WL-<case-slug> <title>' with a lowercase case slug.`),
        );
      } else {
        caseIds.add(slug);
        const expected = anchorLine(`wl-${slug}`);
        if (lines[index - 2] !== expected || lines[index - 1] !== "") {
          errors.push(
            prefix(`expected '${expected}' followed by a blank line above this heading.`),
          );
        }
      }
    }

    const anchor = caseAnchor.exec(line)?.[1];
    if (anchor === undefined) continue;
    const slug = worktreeHeadingSlug(lines[index + 2] ?? "");
    if (lines[index + 1] !== "" || slug !== anchor.slice(3)) {
      errors.push(
        prefix(
          `orphan anchor ${anchor}. Add a blank line followed by '### WL-${anchor.slice(3)} <title>' immediately below it.`,
        ),
      );
      continue;
    }
    const first = anchors.get(anchor);
    if (first === undefined) anchors.set(anchor, index + 1);
    else
      errors.push(
        prefix(
          `duplicate anchor ${anchor} (first at line ${first}). Give the new case its own slug and update its links.`,
        ),
      );
  }

  for (const [index, line] of lines.entries()) {
    if (line === undefined || caseHeading.test(line)) continue;
    for (const [, slug = ""] of line.matchAll(proseCaseId)) {
      if (caseIds.has(slug)) continue;
      const expected = caseSlug.test(slug) ? slug : "<case-slug>";
      errors.push(
        worktreeCaseProblem(
          pathname,
          index + 1,
          `unknown case WL-${slug}. Use an existing case ID or add ${caseBlock(`wl-${expected}`)}`,
        ),
      );
    }
  }

  errors.push(...checkWorktreeCaseLinks(pathname, pathname, lines, anchors));
  const basename = path.posix.basename(pathname);
  for (const doc of otherDocs) {
    if (!doc.contents.includes(basename) || !/#wl-/iu.test(doc.contents)) continue;
    errors.push(
      ...checkWorktreeCaseLinks(doc.pathname, pathname, markdownLines(doc.contents), anchors),
    );
  }
  return errors;
}

function checkWorktreeCaseLinks(
  pathname: string,
  catalogPath: string,
  lines: (string | undefined)[],
  anchors: ReadonlyMap<string, number>,
): string[] {
  const errors: string[] = [];
  const folder = path.posix.dirname(pathname);
  for (const [index, line] of lines.entries()) {
    if (line === undefined || !/#wl-/iu.test(line)) continue;
    const reference = referenceCaseLink.exec(line);
    const links = reference === null ? line.matchAll(inlineCaseLink) : [reference];
    for (const [, target = "", anchor = ""] of links) {
      if (anchors.has(anchor) || target.includes(":") || target.startsWith("//")) continue;
      const resolved = target === "" ? pathname : path.posix.resolve("/", folder, target).slice(1);
      if (resolved !== catalogPath) continue;
      const slug = anchor.slice(3).toLowerCase();
      const expected = caseSlug.test(slug) ? `wl-${slug}` : "wl-<case-slug>";
      errors.push(
        worktreeCaseProblem(
          pathname,
          index + 1,
          `unknown anchor ${anchor}. Link to a case with an explicit lowercase anchor, or add ${caseBlock(expected)}`,
        ),
      );
    }
  }
  return errors;
}

const semverPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

function parseVersion(version: string) {
  const match = semverPattern.exec(version);
  if (!match || (match[4]?.split(".").some((part) => /^0\d+$/u.test(part)) ?? false))
    return undefined;
  return {
    numbers: [BigInt(match[1] ?? "0"), BigInt(match[2] ?? "0"), BigInt(match[3] ?? "0")],
    pre: match[4]?.split("."),
  };
}

function compareVersions(
  a: NonNullable<ReturnType<typeof parseVersion>>,
  b: NonNullable<ReturnType<typeof parseVersion>>,
) {
  for (let i = 0; i < 3; i++) {
    if ((a.numbers[i] ?? 0n) !== (b.numbers[i] ?? 0n))
      return (a.numbers[i] ?? 0n) > (b.numbers[i] ?? 0n) ? 1 : -1;
  }
  return comparePrerelease(a.pre, b.pre);
}

function comparePrerelease(aPre: string[] | undefined, bPre: string[] | undefined) {
  if (!aPre || !bPre) return aPre ? -1 : bPre ? 1 : 0;
  for (let i = 0; i < Math.max(aPre.length, bPre.length); i++) {
    const left = aPre[i],
      right = bPre[i];
    if (left === undefined || right === undefined) return left === undefined ? -1 : 1;
    if (left === right) continue;
    const ln = /^\d+$/u.test(left),
      rn = /^\d+$/u.test(right);
    if (ln && rn) return BigInt(left) > BigInt(right) ? 1 : -1;
    if (ln !== rn) return ln ? -1 : 1;
    return left > right ? 1 : -1;
  }
  return 0;
}

export function checkDocVersions(
  files: { pathname: string; contents: Buffer }[],
  version: string,
): string[] {
  const current = parseVersion(version);
  if (!current)
    throw new Error(
      `Invalid package version ${version}; set a valid semantic version in packages/swarmready/package.json.`,
    );
  const errors: string[] = [];
  for (const { pathname, contents } of files) {
    if (!/^docs\/[^/]+\.md$/u.test(pathname) && pathname !== "packages/swarmready/README.md")
      continue;
    const lines = contents.toString("utf8").split(/\r?\n/u);
    for (const [index, line] of lines.entries()) {
      for (const match of line.matchAll(/@swarm-ax\/swarmready@([^\s`"'<>),;]+)/gu)) {
        const pin = match[1] ?? "";
        const parsed = parseVersion(pin);
        if (!parsed || compareVersions(parsed, current) > 0) {
          const problem = parsed
            ? `pin ${pin} exceeds package version ${version}`
            : `invalid pin ${pin}`;
          errors.push(
            `${pathname}:${index + 1}: swarmready-check(doc-version): ${problem}; use a valid version at or below ${version}.`,
          );
        }
      }
    }
  }
  return errors;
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
