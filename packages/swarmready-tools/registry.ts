import { readdirSync } from "node:fs";

import { atomicWrite, readOptional } from "./src/shared/files.ts";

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
const path = import.meta.dirname + "/src/registry.generated.ts";
if (readOptional(path) !== content) atomicWrite(path, content);
