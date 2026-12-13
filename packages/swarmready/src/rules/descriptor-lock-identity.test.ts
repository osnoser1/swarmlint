import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("descriptor-lock-identity");
const fix = "Capture lock identity from the opened descriptor";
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
