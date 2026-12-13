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
const referenceDefinition = /^ {0,3}\[([^\]]+)\]:\s*(.+)$/u;
const inlineLink =
  /(?<!\\)\[((?:\\.|\[[^\]]*\]|[^[\]\\])*)\]\(((?:<[^>]*>|\\.|[^()<>\\]|\([^()]*\))*)\)/gu;
const referenceLink = /(?<!\\)\[([^\]]+)\](?:\[([^\]]*)\])?/gu;

function labelKey(value: string): string {
  return value.trim().replaceAll(/\s+/gu, " ").toLowerCase();
}

function addAnchor(anchors: Set<string>, title: string): void {
  const slug = title
    .replaceAll(inlineCode, "$2")
    .replaceAll(inlineLink, "$1")
    .replaceAll(/<[^>]+>/gu, "")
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
    if (label !== undefined && !labels.has(labelKey(label || title))) {
      document.links.push({ value: `[${label || title}]`, line });
    }
  }
}

export function readMarkdown(source: string): Document {
  const document: Document = { anchors: new Set(), links: [], commands: [] };
  const content = { prose: [] as Reference[], labels: new Set<string>() };
  let fence: string | undefined;
  let previous = "";
  const text = source.replaceAll(/<!--[\s\S]*?-->/gu, (comment) =>
    comment.replaceAll(/[^\n]/gu, " "),
  );
  for (const [index, value] of text.split(/\r?\n/u).entries()) {
    const line = index + 1;
    const marker = /^\s*(`{3,}|~{3,})/u.exec(value)?.[1];
    if (fence !== undefined) {
      if (marker?.startsWith(fence) === true && value.trim() === marker) fence = undefined;
      else document.commands.push({ value, line });
    } else if (marker !== undefined) {
      fence = marker;
      previous = "";
    } else {
      readContent(document, { value, line }, previous, content);
      previous = value;
    }
  }
  for (const { value, line } of content.prose) readProse(document, value, line, content.labels);
  return document;
}

function readContent(
  document: Document,
  { value, line }: Reference,
  previous: string,
  { labels, prose }: { labels: Set<string>; prose: Reference[] },
): void {
  const [, label, target] = referenceDefinition.exec(value) ?? [];
  if (label !== undefined && target !== undefined) {
    labels.add(labelKey(label));
    addLink(document.links, target, line);
    return;
  }
  const heading = /^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/u.exec(value)?.[1];
  if (heading !== undefined) addAnchor(document.anchors, heading);
  else if (/^ {0,3}(?:=+|-+)\s*$/u.test(value) && previous.trim() !== "") {
    addAnchor(document.anchors, previous);
  }
  for (const match of value
    .replaceAll(inlineCode, "")
    .matchAll(/<(?:a|h[1-6])\s+[^>]*?(?:id|name)=["']([^"']+)["']/giu)) {
    document.anchors.add(match[1] ?? "");
  }
  prose.push({ value, line });
}
