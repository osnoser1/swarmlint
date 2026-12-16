import { readdirSync } from "node:fs";

import { atomicWrite, readOptional, sweepTemporaries } from "./src/shared/files.ts";

const modules = readdirSync(new URL("./src/tools/", import.meta.url))
  .filter((name) => /^[a-z][a-z0-9-]*\.ts$/u.test(name))
  .sort();
const imports = modules.map(
  (file, index) => "import * as tool" + index + ' from "./tools/' + file + '";',
);
const content =
  imports.join("\n") +
  "\nexport const registry = [" +
  modules
    .map((_, index) => "{schema:tool" + index + ".schema,run:tool" + index + ".run}")
    .join(", ") +
  "];\n";
const src = import.meta.dirname + "/src";
sweepTemporaries(src);
if (readOptional(src + "/registry.generated.ts") !== content)
  atomicWrite(src + "/registry.generated.ts", content);
