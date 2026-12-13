import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const headings = [
  'Agent failure it prevents',
  'Configuration',
  'Message contract',
  'Evidence',
  'Cost',
  'Exceptions',
];

const patterns = [
  ['absolute home path', new RegExp(String.raw`\/home\/[^/\s]+(?:\/|(?=\s|$))|\/Users\/[^/\s]+(?:\/|(?=\s|$))|[A-Za-z]:\\Users\\[^\\\s]+(?:\\|(?=\s|$))`, 'g')],
  ['email address', /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi],
  ['private IPv4 address', /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.(?:\d{1,3}\.)\d{1,3}|192\.168\.(?:\d{1,3}\.)\d{1,3})\b/g],
  ['private hostname', /(?<=\/\/)(?:[A-Z0-9-]+\.)+(?:local|internal|lan)(?![A-Z0-9_-])|(?<![A-Z0-9_.-]|(?<!\/)\/)(?:[A-Z0-9-]+\.)+(?:local|internal|lan)(?![A-Z0-9_-]|\.[A-Z0-9])/gi],
];

function diag(pathname, line, check, what, fix) {
  return `${pathname}:${line}: swarmready-check(${check}): ${what}. ${fix}`;
}

function parseFrontmatter(text, pathname, errors) {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') {
    errors.push(diag(pathname, 1, 'schema', 'missing opening frontmatter delimiter', 'Add a leading --- line.'));
    return null;
  }
  const end = lines.indexOf('---', 1);
  if (end < 0) {
    errors.push(diag(pathname, 1, 'schema', 'missing closing frontmatter delimiter', 'Close frontmatter with a --- line.'));
    return null;
  }
  const fields = new Map();
  for (let i = 1; i < end; i += 1) {
    const raw = lines[i];
    const match = raw.match(/^([a-z][a-z-]*):\s*(.*?)\s*$/);
    if (!match) {
      errors.push(diag(pathname, i + 1, 'schema', 'frontmatter must use flat key: value entries', 'Use a lowercase key followed by : and one value.'));
      continue;
    }
    const [, key, rawValue] = match;
    if (fields.has(key)) {
      errors.push(diag(pathname, i + 1, 'schema', `duplicate frontmatter key ${key}`, `Keep one ${key}: entry.`));
      continue;
    }
    fields.set(key, { value: rawValue.replace(/\s+#.*$/, '').trim(), line: i + 1 });
  }
  return { fields, body: lines.slice(end + 1), bodyLine: end + 2 };
}

function validateRule(text, pathname) {
  const errors = [];
  const match = pathname.match(/^rules\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/);
  if (!match) {
    errors.push(diag(pathname, 1, 'schema', 'rule path must be rules/<tool>/<rule-name>.md using lowercase kebab-case', 'Move it to rules/<tool>/<rule-name>.md with lowercase kebab-case segments.'));
  }
  const parsed = parseFrontmatter(text, pathname, errors);
  if (!parsed) return { errors, id: null };
  const { fields, body, bodyLine } = parsed;
  const allowed = new Set(['id', 'kind', 'verdict', 'applies-to', 'blocking', 'status']);
  for (const [key, item] of fields) {
    if (!allowed.has(key)) errors.push(diag(pathname, item.line, 'schema', `unknown frontmatter key ${key}`, 'Remove the key; only id, kind, verdict, applies-to, blocking, and status are supported.'));
  }
  for (const key of ['id', 'kind', 'verdict', 'applies-to', 'blocking']) {
    if (!fields.has(key)) errors.push(diag(pathname, 1, 'schema', `missing required frontmatter key ${key}`, `Add ${key}: with a valid value to frontmatter.`));
  }
  const id = fields.get('id')?.value;
  if (match && id !== `${match[1]}/${match[2]}`) {
    const line = fields.get('id')?.line ?? 1;
    errors.push(diag(pathname, line, 'schema', `id must match path (${match[1]}/${match[2]})`, `Set id: ${match[1]}/${match[2]}.`));
  }
  const verdict = fields.get('verdict')?.value;
  const kind = fields.get('kind')?.value;
  if (fields.has('kind') && !['lint', 'check', 'ci', 'template'].includes(kind)) {
    errors.push(diag(pathname, fields.get('kind').line, 'schema', 'kind must be lint, check, ci, or template', 'Set kind to lint, check, ci, or template.'));
  }
  if (fields.has('verdict') && !['adopt', 'discourage', 'avoid'].includes(verdict)) {
    errors.push(diag(pathname, fields.get('verdict').line, 'schema', 'verdict must be adopt, discourage, or avoid', 'Set verdict to adopt, discourage, or avoid.'));
  }
  const applies = fields.get('applies-to')?.value;
  if (fields.has('applies-to') && !/^\[\s*[^\],\s]+(?:\s*,\s*[^\],\s]+)*\s*\]$/.test(applies)) {
    errors.push(diag(pathname, fields.get('applies-to').line, 'schema', 'applies-to must be a non-empty flow list', 'Use applies-to: [language, framework] with at least one item.'));
  }
  const blocking = fields.get('blocking')?.value;
  if (fields.has('blocking') && !['true', 'false'].includes(blocking)) {
    errors.push(diag(pathname, fields.get('blocking').line, 'schema', 'blocking must be true or false', 'Set blocking: true or blocking: false.'));
  }
  const status = fields.get('status');
  if (status && status.value !== 'planned') errors.push(diag(pathname, status.line, 'schema', 'status only supports planned', 'Set status: planned or remove the status key.'));

  const sectionRanges = new Map();
  const found = [];
  let fence = null;
  body.forEach((line, index) => {
    if (fence) {
      const close = line.match(/^ {0,3}(`+|~+)\s*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      return;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      return;
    }
    if (!line.startsWith('## ')) return;
    const title = line.slice(3).trim();
    found.push({ title, line: bodyLine + index });
    if (!sectionRanges.has(title)) sectionRanges.set(title, { start: index + 1, line: bodyLine + index });
  });
  for (const { title, line } of found) {
    if (!headings.includes(title)) errors.push(diag(pathname, line, 'schema', `unexpected level-two heading ${title}`, `Use only these sections in order: ${headings.join(', ')}.`));
  }
  for (const title of headings) {
    const entries = found.filter((heading) => heading.title === title);
    if (entries.length !== 1) errors.push(diag(pathname, entries[1]?.line ?? bodyLine, 'schema', `section ${title} must appear exactly once`, `Add or keep one ## ${title} heading.`));
  }
  const expected = found.filter((heading) => headings.includes(heading.title)).map((heading) => heading.title);
  if (expected.join('\0') !== headings.join('\0')) errors.push(diag(pathname, found[0]?.line ?? bodyLine, 'schema', 'required sections are out of order', `Order the ## headings as: ${headings.join(', ')}.`));
  if (verdict === 'adopt' || verdict === 'avoid') {
    for (const title of ['Evidence', 'Cost']) {
      const section = sectionRanges.get(title);
      if (!section) continue;
      const next = found.find((heading) => heading.line > section.line)?.line ?? bodyLine + body.length;
      const content = body.slice(section.start, next - bodyLine).join('\n').trim();
      if (!content) errors.push(diag(pathname, section.line, 'schema', `${title} section must be non-empty for ${verdict}`, `Add measured ${title.toLowerCase()} details under ## ${title}.`));
      if (title === 'Evidence' && content && !(/https?:\/\/\S+/.test(content) || /(?:\bPR\s+)?#\d+\b/i.test(content) || /\bcommit\s+[0-9a-f]{7,}\b/i.test(content))) {
        errors.push(diag(pathname, section.line, 'schema', 'Evidence must contain a link, PR/issue number, or commit hash', 'Add an http(s) link, PR #<n>, #<n>, or commit <7+ hex chars> under ## Evidence.'));
      }
    }
  }
  return { errors, id };
}

async function ruleFiles(root, dir = path.join(root, 'rules')) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) {
    if (error.code === 'ENOENT' && dir === path.join(root, 'rules')) throw new Error(`rules/ directory is missing from ${root}`);
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await ruleFiles(root, full));
    else if (entry.isFile() && entry.name.endsWith('.md') && full !== path.join(root, 'rules', '_template.md')) files.push(full);
  }
  return files.sort();
}

export async function checkSchema(root = process.cwd()) {
  const errors = [];
  const ids = new Map();
  for (const file of await ruleFiles(root)) {
    const pathname = path.relative(root, file).split(path.sep).join('/');
    const result = validateRule(await readFile(file, 'utf8'), pathname);
    errors.push(...result.errors);
    if (result.id) {
      if (ids.has(result.id)) errors.push(diag(pathname, 1, 'schema', `duplicate rule id ${result.id}`, `Give this rule a unique id; ${ids.get(result.id)} already uses it.`));
      else ids.set(result.id, pathname);
    }
  }
  return errors;
}

function binary(buffer) { return buffer.includes(0); }

export async function checkPrivacyFiles(files, privateTerms = []) {
  const errors = [];
  for (const { pathname, contents } of files) {
    if (path.basename(pathname).toUpperCase() === 'LICENSE' || binary(contents)) continue;
    const text = contents.toString('utf8');
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      for (const [label, pattern] of patterns) {
        pattern.lastIndex = 0;
        for (const found of line.matchAll(pattern)) {
          if (label === 'email address' && (/^noreply@/i.test(found[0]) || /^[^@\s]+@users\.noreply\.github\.com$/i.test(found[0]))) continue;
          errors.push(diag(pathname, index + 1, 'privacy', label, 'Replace it with an anonymized reference or a public-safe value.'));
        }
      }
      for (const term of privateTerms) {
        if (term && line.toLocaleLowerCase().includes(term.toLocaleLowerCase())) {
          errors.push(diag(pathname, index + 1, 'privacy', 'private term', 'Replace it with an anonymized reference ("a sibling repo").'));
        }
      }
    }
  }
  return errors;
}

async function termsFromEnvironment() {
  const configured = process.env.SWARMREADY_PRIVATE_TERMS_FILE;
  const candidate = configured || path.join(homedir(), '.config/agent-orchestration/private-terms.txt');
  try {
    const terms = (await readFile(candidate, 'utf8')).split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
    return { terms, skipped: false };
  } catch (error) {
    if (configured) throw new Error(`cannot read SWARMREADY_PRIVATE_TERMS_FILE: ${error.message}`);
    return { terms: [], skipped: true };
  }
}

async function trackedFiles(root) {
  const names = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString('utf8').split('\0').filter(Boolean);
  return Promise.all(names.map(async (pathname) => ({ pathname, contents: await readFile(path.join(root, pathname)) })));
}

async function main() {
  const args = process.argv.slice(2);
  let bodyPath;
  if (args.length) {
    if (args.length !== 2 || args[0] !== '--pr-body') throw new Error('usage: node tools/check.mjs [--pr-body <file>]');
    bodyPath = args[1];
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: scriptDir }).toString('utf8').trim();
  if (!root) throw new Error('cannot resolve the git repository root');
  const errors = await checkSchema(root);
  const { terms, skipped } = await termsFromEnvironment();
  const files = await trackedFiles(root);
  errors.push(...await checkPrivacyFiles(files, terms));
  if (bodyPath) errors.push(...await checkPrivacyFiles([{ pathname: bodyPath, contents: await readFile(bodyPath) }], terms));
  for (const error of errors) console.error(error);
  if (skipped) console.log('swarmready-check: private-term scan skipped (no terms file found).');
  console.log(`swarmready-check: ${errors.length ? `${errors.length} problem(s)` : 'all checks passed'}.`);
  process.exitCode = errors.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => { console.error(`swarmready-check: ${error.message}`); process.exitCode = 1; });
}

export { validateRule };
