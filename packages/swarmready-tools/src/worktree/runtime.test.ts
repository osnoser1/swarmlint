import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { nodeProgram, programPath } from "./git-program.ts";
import {
  describeRuntime,
  runtimeProbe,
  supportedRuntime,
  currentRuntime,
  type RuntimeFacts,
} from "./runtime.ts";

const node = (version: string, argv0 = "/usr/bin/node"): RuntimeFacts => ({
  argv0,
  versions: { node: version },
});
const cases: [string, RuntimeFacts, boolean, string][] = [
  ["Node.js 22.17.0", node("22.17.0"), true, "Node.js 22.17.0"],
  ["Node.js 22.18.1", node("22.18.1"), true, "Node.js 22.18.1"],
  ["Node.js 26.15.0", node("26.15.0"), true, "Node.js 26.15.0"],
  ["a real Node.js named nodejs", node("24.17.0", "/usr/bin/nodejs"), true, "Node.js 24.17.0"],
  ["Node.js 22.16.0", node("22.16.0"), false, "Node.js 22.16.0"],
  ["Node.js 20.11.0", node("20.11.0"), false, "Node.js 20.11.0"],
  ["Node.js 9.99.0", node("9.99.0"), false, "Node.js 9.99.0"],
  ["a missing node version", { argv0: "/usr/bin/node", versions: {} }, false, "Node.js undefined"],
  [
    "Bun behind a node name",
    { argv0: "/usr/bin/node", versions: { node: "24.3.0", bun: "1.4.3" } },
    false,
    "Bun 1.4.3",
  ],
  [
    "Deno",
    { argv0: "/usr/bin/deno", versions: { node: "24.2.0", deno: "2.5.0" } },
    false,
    "Deno 2.5.0",
  ],
  ["the native build", node("26.15.0", "scriptc"), false, "the native build"],
];

// Run the launcher's probe text against a stand-in process object.
function probe(facts: RuntimeFacts): { status: number; output: string } {
  let output = "";
  const fake = {
    argv: [facts.argv0],
    versions: facts.versions,
    stdout: { write: (text: string) => (output += text) },
    exit: (status: number) => {
      throw { status };
    },
  };
  try {
    runInNewContext(runtimeProbe, { process: fake, String, Number });
  } catch (error) {
    return { status: (error as { status: number }).status, output };
  }
  throw new Error("The probe did not exit.");
}

void test("one runtime predicate accepts Node.js 22.17.0 or later only", () => {
  for (const [name, facts, supported, description] of cases) {
    assert.equal(supportedRuntime(facts), supported, name);
    assert.equal(describeRuntime(facts), description, name);
    const result = probe(facts);
    assert.equal(result.status, supported ? 0 : 1, name);
    assert.equal(result.output, supported ? "" : description, name);
  }
});

void test("the launcher runs the exact shared probe", () => {
  const launcher = readFileSync(join(import.meta.dirname, "../../npm/bin/swarmready"), "utf8");
  assert.ok(!runtimeProbe.includes("'"), "The probe must fit in single quotes.");
  assert.ok(
    launcher.includes("probe='" + runtimeProbe + "'"),
    "Copy runtimeProbe into npm/bin/swarmready.",
  );
});

void test("nodeProgram uses the shared predicate", () => {
  assert.equal(supportedRuntime(currentRuntime()), true);
  const program = nodeProgram();
  assert.ok(program !== undefined);
  assert.equal(programPath(program), process.execPath);
});
