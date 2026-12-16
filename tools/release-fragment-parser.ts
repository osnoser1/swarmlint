const fragmentPath = /^changes\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u;
const levels = ["patch", "minor", "major"];
const sections = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];
const fragmentHelp = "Run pnpm changes:add <bump> <section> <summary>. See RELEASING.md.";
export const packageNames = ["swarmready", "swarmready-tools"] as const;
export type PackageName = (typeof packageNames)[number];

export function isPackageName(value: string): value is PackageName {
  return packageNames.some((name) => name === value);
}

type Read = (file: string) => string;
export interface Fragment {
  file: string;
  packageName: PackageName;
  level: number;
  section: string;
  bullets: string[];
  supersedes?: string;
}

export function parseFragment(file: string, content: string): Fragment {
  const envelope = /^---\n([\s\S]*?\n)---\n([\s\S]*)$/u.exec(content.replaceAll("\r\n", "\n"));
  const header = envelope?.[1] ?? "";
  const packageLine = /^package: ([^\n]*)\n/mu;
  const packageName = packageLine.exec(header)?.[1] ?? "swarmready";
  const fields = header.replace(packageLine, "");
  const match =
    /^bump: (patch|minor|major|skip)\nsection: ([A-Za-z]+)\n(?:supersedes: (\S+)\n)?$/u.exec(
      fields,
    );
  const bump = match?.[1] ?? "";
  const section = match?.[2] ?? "";
  const supersedes = match?.[3];
  const body = envelope?.[2]?.trim() ?? "";
  if (!isPackageName(packageName))
    throw new Error(`${file}: set package to swarmready or swarmready-tools. ${fragmentHelp}`);
  if (!fragmentPath.test(file) || !sections.includes(section) || body === "")
    throw new Error(`${file}: invalid change fragment. ${fragmentHelp}`);
  if (supersedes !== undefined && (!fragmentPath.test(supersedes) || supersedes === file))
    throw new Error(
      `${file}: set supersedes to another pending fragment path, such as changes/<name>.md. ${fragmentHelp}`,
    );
  const extra = supersedes === undefined ? {} : { supersedes };
  if (bump === "skip" && supersedes !== undefined)
    throw new Error(
      `${file}: a superseding fragment must use patch, minor, or major; to record another skip reason, omit supersedes. ${fragmentHelp}`,
    );
  if (bump === "skip") {
    if (wordCount(body) < 3)
      throw new Error(`${file}: explain the skip in at least three words. ${fragmentHelp}`);
    return { file, packageName, level: -1, section, bullets: [], ...extra };
  }
  const bullets = body
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean);
  if (
    bullets.some(
      (line) =>
        !line.startsWith("- ") ||
        line.includes("<!--") ||
        placeholderBullet(line) ||
        wordCount(line) < 3,
    )
  )
    throw new Error(
      `${file}: write changelog bullets with at least three meaningful words, without placeholders or HTML tags. ${fragmentHelp}`,
    );
  return { file, packageName, level: levels.indexOf(bump), section, bullets, ...extra };
}

function placeholderBullet(line: string): boolean {
  const text = line.slice(2).replaceAll(/\s+/gu, " ").trim();
  const outsideCode = text.replaceAll(/(`+).*?\1/gu, "");
  const tokens = text.split(" ");
  return (
    /\b(?:TODO|TBD|FIXME|XXX)\b/iu.test(text) ||
    text.startsWith("...") ||
    (tokens.every((token) => token.length === 1) && new Set(tokens).size === 1) ||
    /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*?)?\s*\/?>/iu.test(outsideCode)
  );
}

function wordCount(text: string): number {
  return text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
}

export function fragments(files: string[], read: Read): Fragment[] {
  return files.sort().map((file) => parseFragment(file, read(file)));
}

/** Drop pending fragments that another pending fragment supersedes. */
export function effectiveFragments(pending: Fragment[]): Fragment[] {
  const byPath = new Map(pending.map((note) => [note.file, note]));
  for (const { file, packageName, supersedes } of pending) {
    const original = supersedes === undefined ? undefined : byPath.get(supersedes);
    if (original !== undefined && original.packageName !== packageName)
      throw new Error(
        `${file}: supersedes ${original.file} from another package. Set package: ${original.packageName} or point supersedes at a pending fragment for ${packageName}.`,
      );
    const seen = new Set<string>();
    for (
      let current: string | undefined = file;
      current !== undefined;
      current = byPath.get(current)?.supersedes
    ) {
      if (seen.has(current))
        throw new Error(
          `${file}: supersedes chain loops through ${[...seen].join(", ")}. Point supersedes at the original fragment only.`,
        );
      seen.add(current);
    }
  }
  const superseded = new Set(
    pending.flatMap(({ supersedes }) =>
      supersedes !== undefined && byPath.has(supersedes) ? [supersedes] : [],
    ),
  );
  return pending.filter(({ file }) => !superseded.has(file));
}
