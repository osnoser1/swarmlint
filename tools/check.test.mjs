import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkPrivacyFiles, checkSchema, validateRule } from './check.mjs';

const validRule = `---
id: typescript/no-console
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents
Agents leave debug output.

## Configuration
Enable the rule.

## Message contract
Use the project logger.

## Evidence
https://example.com/guide

## Cost
Measured 3 violations and 2 ms runtime.

## Exceptions
Allow temporary local debugging.
`;

async function tempDir(t, prefix = 'swarmlint-check-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('accepts a valid rule and path', () => {
  assert.deepEqual(validateRule(validRule, 'rules/typescript/no-console.md').errors, []);
});

const badRules = [
  ['path format', validRule, 'rules/TypeScript/no-console.md', /rule path must be/],
  ['frontmatter delimiter', validRule.replace(/^---/, '+++'), 'rules/typescript/no-console.md', /missing opening frontmatter/],
  ['flat entry format', validRule.replace('id: typescript/no-console', '  id: typescript/no-console'), 'rules/typescript/no-console.md', /flat key: value/],
  ['duplicate key', validRule.replace('blocking: true', 'blocking: true\nblocking: false'), 'rules/typescript/no-console.md', /duplicate frontmatter key/],
  ['unknown key', validRule.replace('blocking: true', 'blocking: true\nowner: team'), 'rules/typescript/no-console.md', /unknown frontmatter key/],
  ['required key', validRule.replace('blocking: true\n', ''), 'rules/typescript/no-console.md', /missing required frontmatter key blocking/],
  ['id/path match', validRule.replace('id: typescript/no-console', 'id: typescript/no-debug'), 'rules/typescript/no-console.md', /id must match path/],
  ['verdict enum', validRule.replace('verdict: adopt', 'verdict: allow'), 'rules/typescript/no-console.md', /verdict must be/],
  ['flow list', validRule.replace('applies-to: [typescript]', 'applies-to: typescript'), 'rules/typescript/no-console.md', /non-empty flow list/],
  ['blocking enum', validRule.replace('blocking: true', 'blocking: yes'), 'rules/typescript/no-console.md', /blocking must be/],
  ['status enum', validRule.replace('blocking: true', 'blocking: true\nstatus: active'), 'rules/typescript/no-console.md', /status only supports/],
  ['unexpected section', validRule.replace('## Exceptions', '## Other\nStuff\n\n## Exceptions'), 'rules/typescript/no-console.md', /unexpected level-two heading/],
  ['missing section', validRule.replace('## Configuration\nEnable the rule.\n\n', ''), 'rules/typescript/no-console.md', /section Configuration must appear exactly once/],
  ['duplicate section', validRule.replace('## Configuration', '## Agent failure it prevents\nMore\n\n## Configuration'), 'rules/typescript/no-console.md', /must appear exactly once/],
  ['section order', validRule.replace('## Configuration', '## Message contract\nUse the project logger.\n\n## Configuration').replace('## Message contract\nUse the project logger.\n\n## Evidence', '## Evidence'), 'rules/typescript/no-console.md', /out of order/],
  ['empty evidence', validRule.replace('https://example.com/guide', ''), 'rules/typescript/no-console.md', /Evidence section must be non-empty/],
  ['evidence reference', validRule.replace('https://example.com/guide', 'A study supports this.'), 'rules/typescript/no-console.md', /Evidence must contain a link/],
  ['empty cost', validRule.replace('Measured 3 violations and 2 ms runtime.', ''), 'rules/typescript/no-console.md', /Cost section must be non-empty/],
];

for (const [name, content, pathname, diagnostic] of badRules) {
  test(`reports schema error: ${name}`, () => {
    assert.match(validateRule(content, pathname).errors.join('\n'), diagnostic);
  });
}

test('reports duplicate ids across rule files', async (t) => {
  const root = await tempDir(t);
  await mkdir(path.join(root, 'rules/typescript'), { recursive: true });
  await writeFile(path.join(root, 'rules/typescript/one.md'), validRule);
  await writeFile(path.join(root, 'rules/typescript/two.md'), validRule);
  assert.match((await checkSchema(root)).join('\n'), /duplicate rule id typescript\/no-console/);
});

test('detects each generic privacy pattern and allows noreply addresses', async () => {
  const cases = [
    ['home path', ['/','home','/','alice','/work/file'].join(''), /absolute home path/],
    ['macOS home path', ['/','Users','/','alice','/work/file'].join(''), /absolute home path/],
    ['Windows home path', 'C:\\Users\\alice\\work', /absolute home path/],
    ['email', ['person','@','example','.','com'].join(''), /email address/],
    ['10/8', ['10','1','2','3'].join('.'), /private IPv4/],
    ['172.16/12', ['172','31','2','3'].join('.'), /private IPv4/],
    ['192.168/16', ['192','168','1','2'].join('.'), /private IPv4/],
    ['local hostname', ['db','.','example','.','local'].join(''), /private hostname/],
    ['internal hostname', ['db','.','example','.','internal'].join(''), /private hostname/],
    ['lan hostname', ['db','.','example','.','lan'].join(''), /private hostname/],
  ];
  for (const [name, value, diagnostic] of cases) {
    const errors = await checkPrivacyFiles([{ pathname: 'fixture.txt', contents: Buffer.from(value) }]);
    assert.match(errors.join('\n'), diagnostic, name);
  }
  assert.deepEqual(await checkPrivacyFiles([{ pathname: 'fixture.txt', contents: Buffer.from(['noreply','@','example','.','com'].join('')) }]), []);
});

test('private term diagnostic never echoes the term', async () => {
  const secretPlaceholder = 'invented-private-placeholder';
  const errors = await checkPrivacyFiles([{ pathname: 'fixture.txt', contents: Buffer.from(`value: ${secretPlaceholder}`) }], [secretPlaceholder]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /private term/);
  assert.doesNotMatch(errors[0], new RegExp(secretPlaceholder));
});

test('skips binary content and the LICENSE file', async () => {
  const errors = await checkPrivacyFiles([
    { pathname: 'image.bin', contents: Buffer.from([0, 1, 2]) },
    { pathname: 'LICENSE', contents: Buffer.from([['/','home','/','alice'].join(''), ['user','@','example','.','com'].join('')].join(' ')) },
  ]);
  assert.deepEqual(errors, []);
});

test('schema scan ignores rules/_template.md', async (t) => {
  const root = await tempDir(t);
  await mkdir(path.join(root, 'rules'), { recursive: true });
  await writeFile(path.join(root, 'rules/_template.md'), 'not a rule');
  assert.deepEqual(await checkSchema(root), []);
});
