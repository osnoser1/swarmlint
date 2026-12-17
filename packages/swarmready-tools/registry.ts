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
    .map((_, index) => {
      const tool = "tool" + index;
      return "{schema:" + tool + ".schema,run:" + tool + ".run,codes:" + tool + ".codes}";
    })
    .join(", ") +
  "];\n";
const src = import.meta.dirname + "/src";
sweepTemporaries(src);
if (readOptional(src + "/registry.generated.ts") !== content)
  atomicWrite(src + "/registry.generated.ts", content);

const worktree = src + "/worktree";
const gates = readdirSync(worktree + "/gates")
  .filter((name) => name.endsWith(".ts"))
  .sort();
for (const file of gates)
  if (!/^[a-z][a-z0-9-]*\.ts$/u.test(file))
    throw new Error("Rename " + file + " to a lowercase gate module in src/worktree/gates.");
const index =
  gates
    .map((file, i) => "import { gate as gate" + i + ' } from "./gates/' + file + '";')
    .join("\n") +
  "\nexport const gateFiles = " +
  JSON.stringify(gates) +
  ";\nexport const gates = [" +
  gates.map((_, i) => "gate" + i).join(", ") +
  "].sort((a,b)=>a.order-b.order);\n";
sweepTemporaries(worktree);
if (readOptional(worktree + "/gates.generated.ts") !== index)
  atomicWrite(worktree + "/gates.generated.ts", index);
