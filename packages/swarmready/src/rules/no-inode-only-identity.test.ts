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
  "a.dev === c.dev ? a.ino === b.ino : false;",
  "a.dev === b.dev ? true : a.ino === b.ino;",
  "a.dev === b.dev ? a.ino !== b.ino : false;",
  "a.dev !== b.dev ? false : a.ino !== b.ino;",
  "function same() { if (a.dev === b.dev) return false; return a.ino === b.ino; }",
  "function same() { if (a.dev !== b.dev) return false; refresh(); return a.ino === b.ino; }",
  "function same() { if (a.dev !== c.dev) return true; return a.ino !== b.ino; }",
  "function same() { if (a.dev === b.dev) return true; return a.ino !== b.ino; }",
  "function same() { if (a.dev !== b.dev) { log(); } return a.ino !== b.ino; }",
  "function same() { if (a.dev !== b.dev && flag) return false; return a.ino === b.ino; }",
  "function same() { if (!(a.dev !== b.dev)) return false; return a.ino === b.ino; }",
]) {
  rule.invalid(source, source, fix);
}

for (const source of [
  "a.dev === b.dev && a.ino === b.ino;",
  "a.ino === b.ino && (allowed && b.dev === a.dev);",
  "a.ino !== b.ino || (a.dev !== b.dev || a.birthtimeMs !== b.birthtimeMs);",
  "Object.is(a.ino, b.ino) && Object.is(a.dev, b.dev);",
  "function same() { if (b.dev !== a.dev) { return false; } return a.ino === b.ino; }",
  "function same() { if (a.dev !== b.dev) return true; return a.ino !== b.ino; }",
  "function same() { if (a.dev !== b.dev) return false; return a.ino !== b.ino; }",
  "function same() { if (a.dev !== b.dev) throw Error(); return a.ino !== b.ino; }",
  "function same() { while (flag) { if (a.dev !== b.dev) continue; return a.ino !== b.ino; } }",
  "function same() { while (flag) { if (a.dev !== b.dev) break; return a.ino !== b.ino; } }",
  "function same() { if (!(a.dev === b.dev)) return true; return a.ino !== b.ino; }",
  "function same() { if (a.dev !== b.dev || otherCheck()) return false; return a.ino === b.ino; }",
  "function same() { if (a.dev !== b.dev || a.ino !== b.ino) return false; return true; }",
  "a.dev === b.dev ? a.ino === b.ino : false;",
  "a.dev !== b.dev ? false : a.ino === b.ino;",
  "a.dev !== b.dev ? true : a.ino !== b.ino;",
  "a.dev === b.dev ? a.ino !== b.ino : true;",
  "a.ino === 0;",
  "const inode = a.ino;",
]) {
  rule.valid(source, source);
}
