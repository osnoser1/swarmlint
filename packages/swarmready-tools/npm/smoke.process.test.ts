import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { runCommand, runCommandAsync } from "../../../tools/git.ts";

// smoke.sh guards every release. Run it against stub packages and check that
// each wrong worktree answer fails it, so a broken binary cannot pass.
type Answer = { stdout: string; status?: number; stderr?: string };
type Answers = { contract?: Answer; inventory?: Answer; fallback?: Answer };

const target = process.platform + "-" + process.arch + (process.platform === "linux" ? "-gnu" : "");
const ok = { stdout: '{"schema":1,"ok":true,"data":{},"error":null}' };
const error = (code: string, status = 1) => ({
  stdout: `{"schema":1,"ok":false,"data":null,"error":{"code":"${code}"}}`,
  status,
});
const launcher = readFileSync(join(import.meta.dirname, "bin", "swarmready"), "utf8");
const smoke = join(import.meta.dirname, "smoke.sh");

function write(path: string, text: string, mode = 0o644) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
}

function nativeShim({ contract = ok, inventory = ok }: Answers) {
  const answer = ({ stdout, status = 0, stderr = "" }: Answer) =>
    `printf '%s\\n' '${stdout}'; if [ -n '${stderr}' ]; then echo '${stderr}' >&2; fi; exit ${status}`;
  return [
    "#!/bin/sh",
    'case "$1 $2" in',
    `  "evidence schema") echo '{"name":"evidence"}' ;;`,
    `  "worktree contract") ${answer(contract)} ;;`,
    `  "worktree inventory") ${answer(inventory)} ;;`,
    "  *) exit 99 ;;",
    "esac",
    "",
  ].join("\n");
}

function fallbackCli({ fallback = ok }: Answers) {
  const { stdout, status = 0, stderr = "" } = fallback;
  return [
    "const [tool, command] = process.argv.slice(2);",
    'if (tool === "evidence" && command === "schema") console.log(\'{"name":"evidence"}\');',
    'else if (tool === "worktree" && command === "contract") {',
    `  console.log(${JSON.stringify(stdout)});`,
    `  if (${JSON.stringify(stderr)}) console.error(${JSON.stringify(stderr)});`,
    `  process.exitCode = ${status};`,
    "} else process.exitCode = 99;",
    "",
  ].join("\n");
}

function pack(dir: string, file: string, files: Record<string, [string, number?]>) {
  const stage = mkdtempSync(join(dir, "stage-"));
  for (const [path, [text, mode]] of Object.entries(files))
    write(join(stage, "package", path), text, mode);
  const result = runCommand(
    "tar",
    ["-czf", join(dir, "assets", file), "-C", stage, "package"],
    dir,
  );
  assert.equal(result.status, 0, result.stderr);
}

async function runSmoke(root: string, name: string, answers: Answers) {
  const dir = join(root, name.replace(/\W+/gu, "-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  const version = "0.0.0-smoke";
  pack(dir, `swarm-ax-swarmready-tools-${version}.tgz`, {
    "package.json": [
      JSON.stringify({
        name: "@swarm-ax/swarmready-tools",
        version,
        type: "module",
        bin: { swarmready: "bin/swarmready", "swarmready-evidence": "bin/swarmready-evidence" },
        exports: { "./evidence": "./dist/evidence/index.js" },
      }),
    ],
    "bin/swarmready": [launcher, 0o755],
    "bin/swarmready-evidence": [launcher, 0o755],
    "dist/cli.js": [fallbackCli(answers)],
    "dist/evidence/index.js": ["export const createEvidenceStore = () => {};\n"],
  });
  pack(dir, `swarm-ax-swarmready-tools-${target}-${version}.tgz`, {
    "package.json": [JSON.stringify({ name: `@swarm-ax/swarmready-tools-${target}`, version })],
    "bin/swarmready": [nativeShim(answers), 0o755],
  });
  return runCommandAsync("sh", [smoke, "npm", target, "node"], dir, { timeout: 120000 });
}

void test("the release smoke fails every wrong worktree answer", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tools-smoke-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.npm_config_cache = join(root, "npm-cache");
  const cases: [string, Answers][] = [
    ["inventory usage error", { inventory: error("WORKTREE_USAGE", 2) }],
    ["inventory stale gate index", { inventory: error("WORKTREE_GATE_INDEX") }],
    ["inventory build checkout read", { inventory: error("COMMAND_FAILED") }],
    ["inventory discovery failure", { inventory: error("WORKTREE_DISCOVERY") }],
    ["inventory unsupported platform", { inventory: error("UNSUPPORTED_PLATFORM") }],
    [
      "inventory error without a code",
      { inventory: { stdout: '{"schema":1,"ok":false,"error":{}}', status: 1 } },
    ],
    ["inventory ok with exit 1", { inventory: { ...ok, status: 1 } }],
    ["contract ok with exit 1 and stderr", { contract: { ...ok, status: 1, stderr: "noise" } }],
    ["contract ok with stderr", { contract: { ...ok, stderr: "noise" } }],
    ["fallback contract stale gate index", { fallback: error("WORKTREE_GATE_INDEX") }],
  ];
  const [good, bad] = await Promise.all([
    runSmoke(root, "good", {}),
    Promise.all(
      cases.map(async ([name, answers]) => ({ name, result: await runSmoke(root, name, answers) })),
    ),
  ]);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  for (const { name, result } of bad) {
    assert.notEqual(result.status, 0, name + " passed the smoke.");
    // Each case names the failing command; native mode runs unless it says fallback.
    const [mode, command] = name.startsWith("fallback ")
      ? name.split(" ")
      : ["native", name.split(" ")[0]];
    assert.match(
      result.stderr,
      new RegExp(`^${mode} worktree ${command}: expected ok, exit 0`, "mu"),
      name,
    );
  }
});
