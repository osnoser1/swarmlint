import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-inode-only-identity");
const fix = "Compare the device and inode of both files";

for (const source of [
  "a.ino === b.ino;",
  'a["inode"] != b.ino;',
  "Object.is(a.ino, b.ino);",
  "const oldInode = a.ino; oldInode === b.ino;",
  "a.ino === b.ino && a.dev === c.dev;",
  "a.ino === b.ino || a.dev === b.dev;",
  "a.dev === b.dev || (allowed && a.ino === b.ino);",
  "a.ino !== b.ino && a.dev !== b.dev;",
]) {
  rule.invalid(source, source, fix);
}

for (const source of [
  "a.dev === b.dev && a.ino === b.ino;",
  "a.ino === b.ino && (allowed && b.dev === a.dev);",
  "a.ino !== b.ino || (a.dev !== b.dev || a.birthtimeMs !== b.birthtimeMs);",
  "Object.is(a.ino, b.ino) && Object.is(a.dev, b.dev);",
  "a.ino === 0;",
  "const inode = a.ino;",
]) {
  rule.valid(source, source);
}
