import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("descriptor-lock-identity");
const fix = "Capture lock identity from the opened descriptor";
const commonjs = ruleHarness("descriptor-lock-identity", undefined, false, { path: "fixture.cjs" });
for (const [name, escaped] of [
  ["octal escape", "\\157penSync"],
  ["line separator continuation", "op\\\u2028enSync"],
  ["paragraph separator continuation", "op\\\u2029enSync"],
]) {
  commonjs.invalid(
    `resolves a CommonJS operation with ${name}`,
    `const fs = require("node:fs"); fs["${escaped}"](p, "wx"); fs.statSync(p);`,
    fix,
  );
}
const fs = "import { openSync, statSync, lstatSync, fstatSync } from 'node:fs';\n";

rule.invalid(
  "flags stat immediately after exclusive open",
  fs + "const fd = openSync(path, 'wx'); const identity = statSync(path);",
  '"path"',
);
rule.invalid(
  "flags assignment acquisition and capture",
  fs + "fd = openSync(path, 'wx', 0o600);\r\nidentity = lstatSync(path);",
  fix,
);
rule.invalid(
  "flags aliased imports and member path",
  "import { openSync as acquire, statSync as inspect } from 'fs'; const fd = acquire(paths.lock, 'wx'); inspect(paths.lock);",
  fix,
);
rule.invalid(
  "flags grouped acquisition and pathname capture",
  fs + "const fd = openSync(path, 'wx'), identity = statSync(path);",
  fix,
);
rule.invalid(
  "flags returned identity",
  fs + "function lock() { const fd = openSync(path, 'wx'); return statSync(path); }",
  fix,
);
rule.invalid(
  "flags awaited Node file operations",
  "import * as fs from 'node:fs/promises'; async function lock() { const handle = await fs.open(path, 'wx'); return await fs.stat(path); }",
  fix,
);
rule.valid(
  "allows descriptor-based identity and subsequent verification",
  fs + "const fd = openSync(path, 'wx'); const owned = fstatSync(fd), current = statSync(path);",
);
rule.valid(
  "allows grouped descriptor capture and later verification",
  fs + "const fd = openSync(path, 'wx'), owned = fstatSync(fd); const current = statSync(path);",
);
rule.valid("allows independent pathname audits", fs + "statSync(path);");
rule.valid("allows different pathnames", fs + "const fd = openSync(path, 'wx'); statSync(other);");
rule.valid("allows other open modes", fs + "const fd = openSync(path, 'r'); statSync(path);");
rule.valid(
  "allows unrelated open functions",
  "import { openSync } from './storage'; import { statSync } from 'node:fs'; openSync(path, 'wx'); statSync(path);",
);
rule.valid(
  "honors shadowed bindings",
  fs + "function lock(statSync) { openSync(path, 'wx'); statSync(path); }",
);
rule.valid(
  "allows deferred inspections",
  fs + "const fd = openSync(path, 'wx'); const inspect = () => statSync(path);",
);
rule.valid(
  "allows ordinary metadata inspection",
  fs + "openSync(path, 'wx'); const owner = statSync(path).uid;",
);

const withHelper = ruleHarness("descriptor-lock-identity", {
  identityModules: ["./lock-state.ts"],
});
withHelper.invalid(
  "flags a configured imported identity helper",
  "import { openSync } from 'node:fs'; import { fileIdentity as inspect } from './lock-state.ts'; openSync(path, 'wx'); inspect(path);",
  fix,
);
withHelper.valid(
  "allows a different helper module",
  "import { openSync } from 'node:fs'; import { fileIdentity } from './alternate-lock-state.ts'; openSync(path, 'wx'); fileIdentity(path);",
);
withHelper.valid(
  "allows passing the descriptor to the configured helper",
  "import { openSync } from 'node:fs'; import { fileIdentity } from './lock-state.ts'; const fd = openSync(path, 'wx'); fileIdentity(fd);",
);
rule.invalid(
  "matches the same pathname despite property syntax or whitespace",
  fs + "openSync(paths . lock, 'wx'); statSync(paths['lock']);",
  fix,
);
rule.invalid(
  "matches equal string paths written with different quotes",
  fs + "openSync('./lock', 'wx'); statSync(\"./lock\");",
  fix,
);
rule.valid(
  "allows consecutive pathname inspection after a callback-based open",
  "import { open, statSync } from 'node:fs'; open(path, 'wx', callback); statSync(path);",
);
rule.invalid(
  "flags a pathname lookup via the Node promises property",
  "import fs from 'node:fs'; async function lock() { await fs.promises.open(path, 'wx'); return fs.promises.lstat(path); }",
  fix,
);
rule.invalid(
  "flags a pathname lookup via an aliased Node promises import",
  "import { promises as fs } from 'node:fs'; async function lock() { await fs.open(path, 'wx'); return fs.stat(path); }",
  fix,
);
rule.invalid(
  "matches a static template pathname and a string pathname",
  fs + "openSync(`./lock`, 'wx'); statSync('./lock');",
  fix,
);

rule.invalid(
  "finds identity acquisition in a following try",
  fs + "const fd = openSync(path, 'wx'); try { statSync(path); } finally { close(fd); }",
  fix,
);
rule.invalid(
  "pairs across an intervening statement",
  fs + "const fd = openSync(path, 'wx'); recordAcquisition(); statSync(path);",
  fix,
);
rule.invalid(
  "flags an inode read and a const path alias",
  fs + "const q = path; const fd = openSync(path, 'wx'); statSync(q).ino;",
  fix,
);
rule.invalid(
  "finds the lookup within Promise.all",
  "import { open, stat } from 'node:fs/promises'; async function lock() { await open(path, 'wx'); return await Promise.all([stat(path)]); }",
  fix,
);
rule.invalid(
  "resolves require with destructuring",
  "const { openSync, statSync } = require('fs'); openSync(path, 'wx'); statSync(path);",
  fix,
);
rule.invalid(
  "resolves a destructured acquisition alias",
  "const { openSync: acquire, statSync } = require('fs'); acquire(path, 'wx'); statSync(path);",
  fix,
);
rule.invalid(
  "resolves an escaped acquisition name",
  "import { op\\u0065nSync as acquire, statSync } from 'fs'; acquire(path, 'wx'); statSync(path);",
  fix,
);
rule.invalid(
  "preserves a promisified acquisition reference",
  "import { promisify } from 'node:util'; import { openSync, statSync } from 'node:fs'; promisify(openSync)(path, 'wx'); statSync(path);",
  fix,
);
for (const flag of [
  "'ax'",
  "'wx+'",
  "'ax+'",
  "constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY",
]) {
  rule.invalid(
    `checks exclusive flag ${flag}`,
    fs + `import { constants } from 'node:fs'; openSync(path, ${flag}); statSync(path);`,
    fix,
  );
}
rule.valid(
  "allows scopes with distinct paths of the same name",
  fs + "{ const p = a; openSync(p, 'wx'); try { const p = b; statSync(p); } finally {} }",
);
rule.valid(
  "allows pathname verification after a configured descriptor helper",
  "import { openSync, statSync } from 'node:fs'; const fd = openSync(path, 'wx'); const identity = fromDescriptor(fd); statSync(path);",
);
rule.valid(
  "allows inspection of a changed path",
  fs + "let p = first; openSync(p, 'wx'); p = other; statSync(p);",
);
rule.valid(
  "allows pathname lookup after async descriptor capture",
  "import { open, stat } from 'node:fs/promises'; async function lock() { const handle = await open(path, 'wx'); await handle.stat(); return await stat(path); }",
);
rule.valid(
  "allows stat before an asynchronous open has completed",
  "import { open, stat } from 'node:fs/promises'; const pending = open(path, 'wx'); stat(path);",
);
rule.valid(
  "allows lookalike O_EXCL flags",
  fs + "const constants = { O_EXCL: 0 }; openSync(path, constants.O_EXCL); statSync(path);",
);
rule.valid(
  "allows a source path snapshot before the variable changes",
  fs + "let p = first; const previous = p; p = second; openSync(p, 'wx'); statSync(previous);",
);
rule.valid(
  "allows an exclusive bit without a creation bit",
  fs + "import { constants } from 'node:fs'; openSync(path, constants.O_EXCL); statSync(path);",
);
rule.invalid(
  "matches computed pathname properties and aliases to the same binding",
  fs + "const p = paths[key]; const q = p; openSync(p, 'wx'); statSync(q);",
  fix,
);
rule.invalid(
  "resolves an escaped static fs specifier",
  "import { openSync, statSync } from 'node:\\x66s'; openSync(path, 'wx'); statSync(path);",
  fix,
);
rule.invalid(
  "resolves an escaped require with a computed fs specifier",
  "const name = 'f' + 's'; const fs = requ\\u0069re(name); fs.openSync(path, 'wx'); fs.statSync(path);",
  fix,
);
rule.invalid(
  "resolves a dynamic import with intervening trivia and a computed specifier",
  "async function lock() { const name = 'f' + 's/promises'; const fs = await import /* source */ (name); await fs.open(path, 'wx'); await fs.stat(path); }",
  fix,
);
rule.invalid(
  "resolves an fs namespace supplied by a dynamic import callback",
  "import('f' + 's').then(fs => { fs.openSync(path, 'wx'); fs.statSync(path); });",
  fix,
);
rule.invalid(
  "resolves a computed member key with an escaped open name",
  "import fs from 'fs'; fs['\\x6fpenSync'](path, 'wx'); fs.statSync(path);",
  fix,
);
rule.invalid(
  "resolves a string-named import that follows the block",
  'function lock() { acquire(path, "wx"); inspect(path); } import { "openSync" as acquire, statSync as inspect } from "fs";',
  fix,
);
rule.invalid(
  "resolves an escaped template mode through a const alias",
  fs + "const mode = `w\\u0078`; openSync(path, mode); statSync(path);",
  fix,
);
rule.invalid(
  "resolves an escaped prefix and line continuation in a string mode",
  fs + "openSync(path, '\\\n\\x77x'); statSync(path);",
  fix,
);
rule.invalid(
  "resolves a bitwise creation flag with an escaped identifier",
  "import { constants, openSync, statSync } from 'fs'; const flags = constants.O_CR\\u0045AT | constants.O_EXCL; openSync(path, flags); statSync(path);",
  fix,
);
rule.invalid(
  "resolves a bitwise creation flag with an escaped string key",
  "import { constants, openSync, statSync } from 'fs'; const flags = constants['O_CR\\x45AT'] | constants.O_EXCL; openSync(path, flags); statSync(path);",
  fix,
);
