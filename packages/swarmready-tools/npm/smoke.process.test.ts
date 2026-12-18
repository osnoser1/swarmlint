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
const linux = "linux-x64-gnu";
const darwin = "darwin-arm64";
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

type Case = {
  name: string;
  answers: Answers;
  // smoke.sh takes the target as an argument, and the launcher picks the
  // host package. Name the tarball for the simulated target and the package
  // for the host, so a Linux host can check the macOS rules too.
  target?: string;
  env?: string[];
  // The command that must fail, and its mode. Omit both for a passing case.
  fails?: [mode: "native" | "fallback", command: "contract" | "inventory"];
};

async function runSmoke(
  root: string,
  { name, answers, target: simulated = linux, env = [] }: Case,
) {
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
  pack(dir, `swarm-ax-swarmready-tools-${simulated}-${version}.tgz`, {
    "package.json": [JSON.stringify({ name: `@swarm-ax/swarmready-tools-${target}`, version })],
    "bin/swarmready": [nativeShim(answers), 0o755],
  });
  return runCommandAsync("env", [...env, "sh", smoke, "npm", simulated, "node"], dir, {
    timeout: 120000,
  });
}

// Signing and hooks that fail every commit, from both global and system config.
function hostileGit(root: string) {
  const hook = join(root, "hooks", "pre-commit");
  write(hook, "#!/bin/sh\necho hostile hook >&2\nexit 1\n", 0o755);
  write(join(root, "hooks", "commit-msg"), "#!/bin/sh\nexit 1\n", 0o755);
  const config = join(root, "home", ".gitconfig");
  write(
    config,
    "[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /nonexistent/gpg\n" +
      `[core]\n\thooksPath = ${join(root, "hooks")}\n`,
  );
  return [
    "HOME=" + join(root, "home"),
    "GIT_CONFIG_GLOBAL=" + config,
    "GIT_CONFIG_SYSTEM=" + config,
  ];
}

void test("the release smoke fails every wrong worktree answer", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tools-smoke-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.npm_config_cache = join(root, "npm-cache");
  const discovery = error("WORKTREE_DISCOVERY");
  const noCode = { stdout: '{"schema":1,"ok":false,"error":{}}', status: 1 };
  const cases: Case[] = [
    { name: "good", answers: {} },
    { name: "good with hostile Git config", answers: {}, env: hostileGit(root) },
    {
      name: "inventory usage error",
      answers: { inventory: error("WORKTREE_USAGE", 2) },
      fails: ["native", "inventory"],
    },
    {
      name: "inventory stale gate index",
      answers: { inventory: error("WORKTREE_GATE_INDEX") },
      fails: ["native", "inventory"],
    },
    {
      name: "inventory build checkout read",
      answers: { inventory: error("COMMAND_FAILED") },
      fails: ["native", "inventory"],
    },
    {
      name: "inventory discovery failure",
      answers: { inventory: discovery },
      fails: ["native", "inventory"],
    },
    {
      name: "inventory unsupported platform",
      answers: { inventory: error("UNSUPPORTED_PLATFORM") },
      fails: ["native", "inventory"],
    },
    {
      name: "inventory error without a code",
      answers: { inventory: noCode },
      fails: ["native", "inventory"],
    },
    {
      name: "inventory ok with exit 1",
      answers: { inventory: { ...ok, status: 1 } },
      fails: ["native", "inventory"],
    },
    {
      name: "contract ok with exit 1 and stderr",
      answers: { contract: { ...ok, status: 1, stderr: "noise" } },
      fails: ["native", "contract"],
    },
    {
      name: "contract ok with stderr",
      answers: { contract: { ...ok, stderr: "noise" } },
      fails: ["native", "contract"],
    },
    {
      name: "fallback contract stale gate index",
      answers: { fallback: error("WORKTREE_GATE_INDEX") },
      fails: ["fallback", "contract"],
    },
    // #614: macOS native inventory may fail closed with exactly this answer.
    { name: "darwin good", answers: {}, target: darwin },
    {
      name: "darwin inventory discovery failure",
      answers: { inventory: discovery },
      target: darwin,
    },
    ...(
      [
        ["build checkout read", error("COMMAND_FAILED")],
        ["usage error", error("WORKTREE_USAGE", 2)],
        ["stale gate index", error("WORKTREE_GATE_INDEX")],
        ["unsupported platform", error("UNSUPPORTED_PLATFORM")],
        ["error without a code", noCode],
        ["discovery failure with stderr", { ...discovery, stderr: "noise" }],
        ["discovery failure with exit 2", { ...discovery, status: 2 }],
      ] as const
    ).map(([name, inventory]): Case => ({
      name: "darwin inventory " + name,
      answers: { inventory },
      target: darwin,
      fails: ["native", "inventory"],
    })),
    {
      name: "darwin contract discovery failure",
      answers: { contract: discovery },
      target: darwin,
      fails: ["native", "contract"],
    },
  ];
  const results = await Promise.all(
    cases.map(async (smokeCase) => ({ smokeCase, result: await runSmoke(root, smokeCase) })),
  );
  for (const { smokeCase, result } of results) {
    const { name, fails } = smokeCase;
    if (fails === undefined) {
      assert.equal(result.status, 0, name + "\n" + result.stdout + result.stderr);
      continue;
    }
    assert.notEqual(result.status, 0, name + " passed the smoke.");
    const [mode, command] = fails;
    assert.match(
      result.stderr,
      new RegExp(`^${mode} worktree ${command}: expected ok, exit 0`, "mu"),
      name,
    );
  }
});
