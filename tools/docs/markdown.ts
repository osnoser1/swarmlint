export interface Reference {
  value: string;
  line: number;
}

interface Document {
  anchors: Set<string>;
  links: Reference[];
  commands: Reference[];
}

const inlineCode = /(?<!`)(`+)(?!`)(.*?)\1(?!`)/gu;
const destination = /^(?:<([^>]+)>|((?:\\.|[^\s()\\]|\([^()]*\))+))/u;
const referenceDefinition = /^ {0,3}\[((?!\^)[^\]]+)\]:\s*(.+)$/u;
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

function decodeEntities(value: string): string {
  return value.replaceAll(/&(#(?:\d+|x[\da-f]+)|[a-z]+);/giu, (entity: string, name: string) => {
    if (!name.startsWith("#")) return entities.get(name) ?? entity;
    const point = Number(name.slice(1).replace(/^x/iu, "0x"));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "\ufffd";
  });
}

function labelKey(value: string): string {
  return value.trim().replaceAll(/\s+/gu, " ").toLowerCase();
}

function addAnchor(anchors: Set<string>, title: string, labels: Set<string>): void {
  const rendered = title
    .replaceAll(inlineLink, "$1")
    .replaceAll(referenceLink, (match: string, text: string, label?: string) =>
      labels.has(labelKey(label === "" ? text : (label ?? text))) ? text : match,
    )
    .replaceAll(/(?<![\p{L}\p{N}_])(_{1,3})(?=\S)(.*?\S)\1(?![\p{L}\p{N}_])/gu, "$2")
    .replaceAll(/<\/?[a-z][^>]*>/giu, "")
    .replaceAll(inlineCode, "$2");
  const slug = decodeEntities(rendered)
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}_\- ]/gu, "")
    .replaceAll(" ", "-");
  let candidate = slug;
  let suffix = 1;
  while (anchors.has(candidate)) {
    candidate = `${slug}-${suffix}`;
    suffix += 1;
  }
  anchors.add(candidate);
}

function addLink(links: Reference[], raw: string, line: number): void {
  const [, angle, bare] = destination.exec(raw.trim()) ?? [];
  const value = angle ?? bare;
  if (value !== undefined)
    links.push({ value: value.replaceAll(/\\([\p{P}\p{S}])/gu, "$1"), line });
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
  for (const match of references.matchAll(referenceLink)) {
    const [, title = "", label] = match;
    const key = labelKey(label === "" ? title : (label ?? title));
    const following = references[match.index + match[0].length];
    if (
      label !== undefined &&
      following !== "[" &&
      following !== "(" &&
      /^\p{L}[\p{L}\p{N} _.-]*$/u.test(title) &&
      /^\p{L}[\p{L}\p{N} _.-]*$/u.test(key) &&
      !labels.has(key)
    ) {
      document.links.push({ value: `[${label === "" ? title : label}]`, line });
    }
  }
}

export function readMarkdown(source: string): Document {
  const document: Document = { anchors: new Set(), links: [], commands: [] };
  const content = { prose: [] as Reference[], labels: new Set<string>(), headings: [] as string[] };
  let fence: string | undefined;
  let inComment = false;
  const code = { continuation: [] as string[] };
  let previous = "";
  const lines = source.split(/\r?\n/u).map((raw) => raw.replace(/^(?: {0,3}>[ \t]?)+/u, ""));
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    const continued = code.continuation.shift();
    let value = continued === undefined ? raw : "CODE" + raw.slice(continued.length);
    const marker = inComment ? undefined : fenceMarker.exec(value)?.[1];
    if (fence !== undefined) {
      if (marker?.startsWith(fence) === true && value.trim() === marker) fence = undefined;
      else document.commands.push({ value, line });
    } else if (marker !== undefined) {
      fence = marker;
      previous = "";
    } else if (!inComment && /^(?: {4}| {0,3}\t)/u.test(value)) {
      document.commands.push({ value, line });
      previous = "";
    } else {
      const cleaned = stripComments(value, inComment, () => paragraphTail(lines, index + 1));
      ({ value, inComment } = cleaned);
      if (cleaned.continuation.length > 0) code.continuation = cleaned.continuation;
      readContent(document, { value, line }, previous, content);
      previous = value;
    }
  }
  const headingAnchors = new Set<string>();
  for (const heading of content.headings) addAnchor(headingAnchors, heading, content.labels);
  document.anchors = headingAnchors.union(document.anchors);
  for (const { value, line } of content.prose) readProse(document, value, line, content.labels);
  return document;
}

function paragraphTail(lines: string[], start: number): string {
  const tail: string[] = [];
  for (const line of lines.slice(start)) {
    if (line.trim() === "" || fenceMarker.test(line) || /^ {0,3}#{1,6}\s/u.test(line)) break;
    tail.push(line);
  }
  return tail.length === 0 ? "" : "\n" + tail.join("\n");
}

function stripComments(
  value: string,
  wasInComment: boolean,
  tail: () => string,
): { value: string; inComment: boolean; continuation: string[] } {
  let inComment = wasInComment;
  let visible = "";
  let start = 0;
  while (start < value.length) {
    if (inComment) {
      const end = value.indexOf("-->", start);
      if (end === -1) return { value: visible, inComment: true, continuation: [] };
      start = end + 3;
      inComment = false;
    }
    commentOrCode.lastIndex = start;
    const token = commentOrCode.exec(value);
    if (token === null) break;
    visible += value.slice(start, token.index);
    start = commentOrCode.lastIndex;
    inComment = token[0] === "<!--";
    if (inComment) continue;

    codeSpan.lastIndex = token.index;
    const sameLine = codeSpan.exec(value);
    if (sameLine !== null) {
      visible += sameLine[0];
      start = codeSpan.lastIndex;
      continue;
    }
    codeSpan.lastIndex = token.index;
    const multiline = codeSpan.exec(value + tail());
    if (multiline !== null) {
      const continuation = multiline[0].split("\n").slice(1);
      return { value: visible + multiline[0].replaceAll("\n", " "), inComment, continuation };
    }
    visible += token[0];
  }
  return { value: visible + value.slice(start), inComment, continuation: [] };
}

function readContent(
  document: Document,
  { value, line }: Reference,
  previous: string,
  { labels, prose, headings }: { labels: Set<string>; prose: Reference[]; headings: string[] },
): void {
  if (/^ {0,3}\[\^[^\]]+\]:/u.test(value)) return;
  const [, label, target] = referenceDefinition.exec(value) ?? [];
  if (label !== undefined && target !== undefined) {
    labels.add(labelKey(label));
    addLink(document.links, target, line);
    return;
  }
  const heading = /^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/u.exec(value)?.[1];
  if (heading !== undefined) headings.push(heading);
  else if (/^ {0,3}(?:=+|-+)\s*$/u.test(value) && previous.trim() !== "") {
    headings.push(previous);
  }
  readHtmlAnchors(document.anchors, value);
  prose.push({ value, line });
}

function readHtmlAnchors(anchors: Set<string>, value: string): void {
  for (const [, element = "", attrs = ""] of value
    .replaceAll(inlineCode, "")
    .matchAll(/<([a-z][\w:-]*)(\s+(?:"[^"]*"|'[^']*'|[^'">])*)>/giu)) {
    for (const [, name = "", double, single, bare] of attrs.matchAll(
      /\s+([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/gu,
    )) {
      const anchor = double ?? single ?? bare;
      if (
        anchor !== undefined &&
        anchor !== "" &&
        (name.toLowerCase() === "id" ||
          (element.toLowerCase() === "a" && name.toLowerCase() === "name"))
      ) {
        anchors.add(decodeEntities(anchor));
      }
    }
  }
}
