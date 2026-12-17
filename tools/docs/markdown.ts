import path from "node:path";

export interface Reference {
  value: string;
  line: number;
}

interface LineRange {
  line: number;
  end?: number;
}

interface Fence extends LineRange {
  marker: string;
}

interface CommentRange extends LineRange {
  openingColumn: number;
}

interface Comments {
  open?: CommentRange;
  ranges: CommentRange[];
}

interface Document {
  anchors: Set<string>;
  uncertainAnchors: boolean;
  links: Reference[];
  commands: Reference[];
  prose: Reference[];
  fences: Fence[];
  comments: CommentRange[];
}

const inlineCode = /(?<!`)(`+)(?!`)(.*?)\1(?!`)/gu;
const destination = /^(?:<([^>]+)>|((?:\\.|[^\s()<>\\]|\([^()]*\))+))/u;
const referenceDefinition = /^ {0,3}\[((?!\^)[^\]]+)\]:[ \t]*(.*)$/u;
const inlineLink =
  /(?<!\\)\[((?:\\.|\[[^\]]*\]|[^[\]\\])*)\]\(((?:<[^>]*>|\\.|[^()<>\\]|\([^()]*\))*)\)/gu;
const referenceLink = /(?<![\\\p{L}\p{N}_\]])\[((?!\^)[^\][\n]+)\](?:\[((?!\^)[^\][\n]*)\])?/gu;
const commentOrCode = /(?<!`)`+(?!`)|<!--/gu;
const codeSpan = new RegExp(inlineCode.source, "suy");
const fenceMarker = /^ {0,3}(`{3,}|~{3,})/u;
const entities = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["quot", '"'],
  ["lt", "<"],
  ["gt", ">"],
  ["nbsp", "\u00a0"],
  ["ndash", "–"],
  ["mdash", "—"],
  ["hellip", "…"],
  ["copy", "©"],
  ["reg", "®"],
  ["eacute", "é"],
  ["Eacute", "É"],
]);

const namedEntity = /&([a-z][a-z\d]*);/giu;
const linkTitle = /^(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?$/u;

function hasUnknownEntity(value: string): boolean {
  return [...value.matchAll(namedEntity)].some(([, name]) => !entities.has(name ?? ""));
}

function decodeEntities(value: string): string {
  return value.replaceAll(
    /&(#(?:\d+|x[\da-f]+)|[a-z][a-z\d]*);/giu,
    (entity: string, name: string) => {
      if (!name.startsWith("#")) return entities.get(name) ?? entity;
      const point = Number(name.slice(1).replace(/^x/iu, "0x"));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "\ufffd";
    },
  );
}

function labelKey(value: string): string {
  return value.trim().replaceAll(/\s+/gu, " ").toLowerCase();
}

function addAnchor(
  document: Document,
  title: string,
  labels: Set<string>,
  counts: Map<string, number>,
): void {
  const { anchors } = document;
  const rendered = title
    .replaceAll(inlineLink, "$1")
    .replaceAll(referenceLink, (match: string, text: string, label?: string) =>
      labels.has(labelKey(label === "" ? text : (label ?? text))) ? text : match,
    )
    .replaceAll(/(?<![\p{L}\p{N}_])(_{1,3})(?=\S)(.*?\S)\1(?![\p{L}\p{N}_])/gu, "$2")
    .replaceAll(/<\/?[a-z][^>]*>/giu, "")
    .replaceAll(inlineCode, "$2");
  if (hasUnknownEntity(rendered)) {
    document.uncertainAnchors = true;
    return;
  }
  const slug = decodeEntities(rendered)
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}_\- ]/gu, "")
    .replaceAll(" ", "-");
  let candidate = slug;
  let suffix = counts.get(slug) ?? 1;
  while (anchors.has(candidate)) {
    candidate = `${slug}-${suffix}`;
    suffix += 1;
  }
  anchors.add(candidate);
  counts.set(slug, suffix);
}

function addLink(links: Reference[], raw: string, line: number): boolean {
  const target = raw.trim();
  const [matched = "", angle, bare] = destination.exec(target) ?? [];
  const value = angle ?? bare;
  if (value === undefined || !linkTitle.test(target.slice(matched.length))) return false;
  links.push({ value: value.replaceAll(/\\([\p{P}\p{S}])/gu, "$1"), line });
  return true;
}

function readProse(document: Document, prose: string, line: number, labels: Set<string>): void {
  for (const [, , code] of prose.matchAll(inlineCode)) {
    document.commands.push({ value: code ?? "", line });
  }
  const text = prose.replaceAll(inlineCode, "CODE");
  const references = text.replaceAll(inlineLink, (_match: string, _label: string, raw: string) => {
    addLink(document.links, raw, line);
    return "";
  });
  if (labels.size === 0) return;
  for (const match of references.matchAll(referenceLink)) {
    const [, title = "", label] = match;
    const key = labelKey(label === "" ? title : (label ?? title));
    const following = references[match.index + match[0].length];
    if (
      label !== undefined &&
      following !== "[" &&
      following !== "(" &&
      title.length > 1 &&
      /^\p{L}[\p{L}\p{N} _.-]*$/u.test(title) &&
      /^\p{L}[\p{L}\p{N} _.-]*$/u.test(key) &&
      !labels.has(key)
    ) {
      document.links.push({ value: `[${label === "" ? title : label}]`, line });
    }
  }
}

export function readMarkdown(source: string): Document {
  const document: Document = {
    anchors: new Set(),
    uncertainAnchors: false,
    links: [],
    commands: [],
    prose: [],
    fences: [],
    comments: [],
  };
  const content = { prose: document.prose, labels: new Set<string>(), headings: [] as string[] };
  let fence: Fence | undefined;
  const comments: Comments = { ranges: document.comments };
  const code = { continuation: [] as string[] };
  let previous = "";
  let consumedLine = -1;
  const lines = source.split(/\r?\n/u).map((raw) => raw.replace(/^(?: {0,3}>[ \t]?)+/u, ""));
  let tails: ReturnType<typeof indexTails> | undefined;
  for (const [index, raw] of lines.entries()) {
    if (index === consumedLine) continue;
    const line = index + 1;
    const continued = code.continuation.shift();
    let value = continued === undefined ? raw : "CODE" + raw.slice(continued.length);
    const marker = comments.open !== undefined ? undefined : fenceMarker.exec(value)?.[1];
    if (fence !== undefined) {
      if (marker?.startsWith(fence.marker) === true && value.trim() === marker) {
        fence.end = line;
        fence = undefined;
      } else document.commands.push({ value, line });
    } else if (marker !== undefined) {
      fence = { line, marker };
      document.fences.push(fence);
      previous = "";
    } else if (comments.open === undefined && /^(?: {4}| {0,3}\t)/u.test(value)) {
      document.commands.push({ value, line });
      previous = "";
    } else {
      const cleaned = stripComments({ value, line }, comments, (length) =>
        paragraphTail(lines, (tails ??= indexTails(lines)), index + 1, length),
      );
      ({ value } = cleaned);
      if (cleaned.continuation.length > 0) code.continuation = cleaned.continuation;
      const continuedReference = readContent(
        document,
        { value, line },
        { previous, next: lines[index + 1] ?? "" },
        content,
      );
      if (continuedReference) consumedLine = index + 1;
      previous = referenceDefinition.test(value) ? "" : value;
    }
  }
  content.headings.push(...htmlHeadings(source, content.prose));
  const headingDocument = { ...document, anchors: new Set<string>() };
  const counts = new Map<string, number>();
  for (const heading of content.headings)
    addAnchor(headingDocument, heading, content.labels, counts);
  document.anchors = headingDocument.anchors.union(document.anchors);
  document.uncertainAnchors = headingDocument.uncertainAnchors;
  for (const { value, line } of content.prose) readProse(document, value, line, content.labels);
  return document;
}

function htmlHeadings(source: string, prose: Reference[]): string[] {
  if (!/<h[1-6]\b/iu.test(source)) return [];
  const text = prose.map(({ value }) => value.replaceAll(inlineCode, "")).join("\n");
  return Array.from(
    text.matchAll(/<(h[1-6])(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?>([^]*?)<\/\1\s*>/giu),
    ([, , heading]) => (heading ?? "").replaceAll(/\s+/gu, " ").trim(),
  );
}

function indexTails(lines: string[]) {
  const positions = new Map<number, number[]>();
  const ends: number[] = [];
  let end = lines.length;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    if (line.trim() === "" || fenceMarker.test(line) || /^ {0,3}#{1,6}\s/u.test(line)) end = i;
    ends[i] = end;
    for (const match of line.matchAll(/`+/gu)) {
      const length = match[0].length;
      const found = positions.get(length) ?? [];
      found.push(i);
      positions.set(length, found);
    }
  }
  return { positions, ends };
}

function paragraphTail(
  lines: string[],
  index: ReturnType<typeof indexTails>,
  start: number,
  length: number,
): string {
  const positions = index.positions.get(length) ?? [];
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((positions[middle] ?? -1) >= start) low = middle + 1;
    else high = middle;
  }
  const closing = positions[low - 1];
  if (closing === undefined || closing >= (index.ends[start] ?? lines.length)) return "";
  return "\n" + lines.slice(start, closing + 1).join("\n");
}

function stripComments(
  { value, line }: Reference,
  comments: Comments,
  tail: (length: number) => string,
): { value: string; continuation: string[] } {
  let visible = "";
  let start = 0;
  while (start < value.length) {
    if (comments.open !== undefined) {
      const end = value.indexOf("-->", start);
      if (end === -1) return { value: visible, continuation: [] };
      start = end + 3;
      comments.open.end = line;
      delete comments.open;
    }
    commentOrCode.lastIndex = start;
    const token = commentOrCode.exec(value);
    if (token === null) break;
    visible += value.slice(start, token.index);
    start = commentOrCode.lastIndex;
    if (token[0] === "<!--") {
      comments.open = { line, openingColumn: start };
      comments.ranges.push(comments.open);
      continue;
    }

    codeSpan.lastIndex = token.index;
    const sameLine = codeSpan.exec(value);
    if (sameLine !== null) {
      visible += sameLine[0];
      start = codeSpan.lastIndex;
      continue;
    }
    codeSpan.lastIndex = token.index;
    const multiline = codeSpan.exec(value + tail(token[0].length));
    if (multiline !== null) {
      const continuation = multiline[0].split("\n").slice(1);
      return { value: visible + multiline[0].replaceAll("\n", " "), continuation };
    }
    visible += token[0];
  }
  return { value: visible + value.slice(start), continuation: [] };
}

function readContent(
  document: Document,
  { value, line }: Reference,
  { previous, next }: { previous: string; next: string },
  { labels, prose, headings }: { labels: Set<string>; prose: Reference[]; headings: string[] },
): boolean {
  if (/^ {0,3}\[\^[^\]]+\]:/u.test(value)) return false;
  const [, label, target] = referenceDefinition.exec(value) ?? [];
  if (label !== undefined && target !== undefined) {
    const continued = target === "";
    if (continued && fenceMarker.test(next)) return false;
    if (addLink(document.links, continued ? next : target, line)) {
      labels.add(labelKey(label));
      return continued;
    }
    return false;
  }
  const heading = /^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/u.exec(value)?.[1];
  if (heading !== undefined) headings.push(heading);
  else if (/^ {0,3}(?:=+|-+)\s*$/u.test(value) && previous.trim() !== "") {
    headings.push(previous);
  }
  readHtmlReferences(document, value, line);
  prose.push({ value, line });
  return false;
}

function readHtmlReferences(document: Document, value: string, line: number): void {
  for (const [, element = "", attrs = ""] of value
    .replaceAll(inlineCode, "")
    .matchAll(/<([a-z][\w:-]*)(\s+(?:"[^"]*"|'[^']*'|[^'">])*)>/giu)) {
    for (const [, name = "", double, single, bare] of attrs.matchAll(
      /\s+([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/gu,
    )) {
      const anchor = double ?? single ?? bare;
      if (
        element.toLowerCase() === "a" &&
        name.toLowerCase() === "href" &&
        anchor !== undefined &&
        anchor !== ""
      ) {
        document.links.push({ value: decodeEntities(anchor), line });
      }
      if (
        anchor !== undefined &&
        anchor !== "" &&
        (name.toLowerCase() === "id" ||
          (element.toLowerCase() === "a" && name.toLowerCase() === "name"))
      ) {
        if (hasUnknownEntity(anchor)) document.uncertainAnchors = true;
        else document.anchors.add(decodeEntities(anchor));
      }
    }
  }
}

export function resolveDocLink(
  file: string,
  value: string,
): { target: string; fragment: string | undefined } | undefined {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(value) || value.startsWith("[")) return undefined;
  const [raw = "", fragment] = value.split(/#(.*)/su);
  const decoded = decode(raw.split("?")[0] ?? "");
  const target =
    decoded === ""
      ? file
      : path.posix
          .normalize(
            decoded.startsWith("/")
              ? decoded.slice(1)
              : path.posix.join(path.posix.dirname(file), decoded),
          )
          .replace(/\/$/u, "");
  return { target, fragment: fragment === undefined ? undefined : decode(fragment) };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
