interface Options {
  skipComments?: boolean;
  skipBlankLines?: boolean;
}

interface State {
  block: boolean;
  quote: string;
  previous: string;
  templates: number[];
}

const prefixKeywords = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);
const prefixPunctuation = new Set("([{,;:=!?&|^~+-*/%<>".split(""));

function regexEnd(line: string, start: number): number {
  let characterClass = false;
  for (let index = start + 1; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\\") index += 1;
    else if (char === "[") characterClass = true;
    else if (char === "]") characterClass = false;
    else if (char === "/" && !characterClass) return index + 1;
  }
  return line.length;
}

function quotedEnd(line: string, start: number, state: State): number {
  for (let index = start; index < line.length; index += 1) {
    if (line[index] === "\\") index += 1;
    else if (state.quote === "`" && line[index] === "$" && line[index + 1] === "{") {
      state.templates.push(0);
      state.quote = "";
      state.previous = "=";
      return index + 2;
    } else if (line[index] === state.quote) {
      state.quote = "";
      return index + 1;
    }
  }
  return line.length;
}

function canStartRegex(previous: string): boolean {
  return previous === "" || prefixKeywords.has(previous) || prefixPunctuation.has(previous);
}

function scanToken(line: string, index: number, state: State): number {
  const char = line[index] ?? "";
  const depth = state.templates.at(-1);
  if (char === "}" && depth === 0) {
    state.templates.pop();
    state.quote = "`";
    state.previous = "value";
    return index + 1;
  }
  if (depth !== undefined && (char === "{" || char === "}"))
    state.templates[state.templates.length - 1] = depth + (char === "{" ? 1 : -1);
  if (char === '"' || char === "'" || char === "`") {
    state.quote = char;
    state.previous = "value";
    return quotedEnd(line, index + 1, state);
  }
  if (char === "/" && canStartRegex(state.previous)) {
    state.previous = "value";
    return regexEnd(line, index);
  }
  if (/[\w$]/u.test(char)) {
    const word = /^[\w$]+/u.exec(line.slice(index))?.[0] ?? char;
    state.previous = word;
    return index + word.length;
  }
  state.previous = char;
  return index + 1;
}

function scanLine(
  line: string,
  state: State,
): { code: boolean; comment: boolean; lineComment: number | undefined } {
  let code = false;
  let comment = state.block;
  let index = 0;
  let lineComment: number | undefined;
  while (index < line.length) {
    const char = line[index] ?? "";
    const next = line[index + 1];
    if (state.block) {
      comment = true;
      const end = line.indexOf("*/", index);
      if (end === -1) break;
      state.block = false;
      index = end + 2;
    } else if (state.quote !== "") {
      code = true;
      index = quotedEnd(line, index, state);
    } else if (char === "/" && next === "/") {
      lineComment = index;
      comment = true;
      break;
    } else if (char === "/" && next === "*") {
      comment = true;
      state.block = true;
      index += 2;
    } else if (/\s/u.test(char)) index += 1;
    else {
      code = true;
      index = scanToken(line, index, state);
    }
  }
  return { code, comment, lineComment };
}

export function countLines(source: string, options: Options): number {
  if (source === "") return 0;
  const lines = source.split(/\r\n|[\n\r\u2028\u2029]/u);
  if (/[\n\r\u2028\u2029]$/u.test(source)) lines.pop();
  if (options.skipComments !== true && options.skipBlankLines !== true) return lines.length;
  const state: State = { block: false, quote: "", previous: "", templates: [] };
  let count = 0;
  for (const line of lines) {
    const { code, comment } = scanLine(line, state);
    if (options.skipComments === true && comment && !code) continue;
    if (options.skipBlankLines === true && line.trim() === "") continue;
    count += 1;
  }
  return count;
}

export function standaloneLineComments(source: string): { line: number; text: string }[] {
  const state: State = { block: false, quote: "", previous: "", templates: [] };
  const comments: { line: number; text: string }[] = [];
  for (const [index, line] of source.split(/\r\n|[\n\r\u2028\u2029]/u).entries()) {
    const result = scanLine(line, state);
    if (result.lineComment !== undefined && line.slice(0, result.lineComment).trim() === "")
      comments.push({ line: index + 1, text: line.slice(result.lineComment + 2).trim() });
  }
  return comments;
}
