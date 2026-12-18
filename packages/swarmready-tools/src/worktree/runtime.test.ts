import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { nodeProgram, programPath } from "./git-program.ts";
import {
  describeRuntime,
  runtimeProbe,
  runtimeSentinel,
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
  // SemVer: a prerelease ranks below its release, build metadata is ignored.
  ...[
    "26.0.0-rc.1",
    "22.17.1-rc.1",
    "22.18.0-nightly.20260101",
    "22.17.0+build.1",
    "22.17.0-0+b",
  ].map((version): [string, RuntimeFacts, boolean, string] => [
    "SemVer " + version,
    node(version),
    !version.startsWith("22.17.0-"),
    "Node.js " + version,
  ]),
  ...[
    "22.17.0-rc.1",
    "22.17.0-alpha.0",
    "22.17.0-nightly.20260101abcdef",
    "22.17.0-v8-canary.1",
    "22.16.99+build.1",
  ].map((version): [string, RuntimeFacts, boolean, string] => [
    "below 22.17.0 " + version,
    node(version),
    false,
    "Node.js " + version,
  ]),
  // Only a plain digit version counts. Each of these parsed as supported once.
  ...["23.abc", "Infinity.0", "1e2.0", "0x17.0", " 23 .0", "22.Infinity", "22.17.garbage"].map(
    (version): [string, RuntimeFacts, boolean, string] => [
      "malformed " + JSON.stringify(version),
      node(version),
      false,
      "Node.js " + version,
    ],
  ),
  ...[
    "23",
    "23.0",
    "22.17",
    "+23.0.0",
    "023x.0.0",
    "23.0.0 ",
    "022.17.0",
    "22.017.0",
    "22.17.00",
    "23.0.0-",
    "23.0.0+",
    "23.0.0-rc..1",
    "23.0.0-rc.01",
    "23.0.0-rc_1",
    "23.0.0+build_1",
    "23.0.0-rc.1+",
    "9".repeat(310) + ".0.0",
    "9007199254740992.0.0",
    "23.9007199254740992.0",
  ].map((version): [string, RuntimeFacts, boolean, string] => [
    "malformed " + JSON.stringify(version),
    node(version),
    false,
    "Node.js " + version,
  ]),
];

// Run the launcher's probe text against a stand-in process object.
function probe(facts: RuntimeFacts): { status: number; output: string } {
  let output = "";
  const fake = {
    argv: [facts.argv0],
    versions: facts.versions,
    stdout: { write: (text: string) => (output += text) },
    exitCode: undefined as number | undefined,
    exit: () => {
      throw new Error("The probe must set exitCode so its output reaches a pipe.");
    },
  };
  runInNewContext(runtimeProbe, { process: fake, String, Number });
  if (fake.exitCode === undefined) throw new Error("The probe set no exit code.");
  return { status: fake.exitCode, output };
}

void test("one runtime predicate accepts Node.js 22.17.0 or later only", () => {
  for (const [name, facts, supported, description] of cases) {
    assert.equal(supportedRuntime(facts), supported, name);
    assert.equal(describeRuntime(facts), description, name);
    const result = probe(facts);
    assert.equal(result.status, supported ? 0 : 1, name);
    assert.equal(result.output, supported ? runtimeSentinel : description, name);
  }
});

void test("the launcher runs the exact shared probe", () => {
  const launcher = readFileSync(join(import.meta.dirname, "../../npm/bin/swarmready"), "utf8");
  assert.ok(!runtimeProbe.includes("'"), "The probe must fit in single quotes.");
  // A shim that echoes the probe must never print the sentinel.
  assert.ok(!runtimeProbe.includes(runtimeSentinel));
  assert.ok(launcher.includes('[ "$found" = ' + runtimeSentinel + " ]"));
  assert.ok(
    launcher.includes("probe='" + runtimeProbe + "'"),
    "Copy runtimeProbe into npm/bin/swarmready.",
  );
});

void test("nodeProgram uses the shared predicate", (t) => {
  assert.equal(supportedRuntime(currentRuntime()), true);
  const program = nodeProgram();
  assert.ok(program !== undefined);
  assert.equal(programPath(program), process.execPath);
  // A real Node.js named nodejs passes: no basename check on execPath.
  const real = process.execPath;
  t.after(() => {
    process.execPath = real;
  });
  for (const name of ["/usr/bin/nodejs", "/opt/node-26/bin/node26"]) {
    process.execPath = name;
    const renamed = nodeProgram();
    assert.ok(renamed !== undefined, name);
    assert.equal(programPath(renamed), name);
  }
});
