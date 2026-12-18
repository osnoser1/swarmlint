import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { runCommand, runCommandAsync } from "../../../tools/git.ts";

// smoke.sh guards every release. Run it against stub packages and check that
// each wrong worktree answer fails it, so a broken binary cannot pass.
type Answer = { stdout: string; status?: number; stderr?: string };
type Commands = { contract?: Answer; inventory?: Answer };
// The native binary's answers, and those of dist/cli.js under Node.
type Answers = { native?: Commands; node?: Commands };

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

function nativeShim({ contract = ok, inventory = ok }: Commands = {}) {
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

function fallbackCli({ contract = ok, inventory = ok }: Commands = {}) {
  const answers = { contract, inventory };
  return [
    "const [tool, command] = process.argv.slice(2);",
    `const answers = ${JSON.stringify(answers)};`,
    'if (tool === "evidence" && command === "schema") console.log(\'{"name":"evidence"}\');',
    'else if (tool === "worktree" && Object.hasOwn(answers, command)) {',
    '  const { stdout, status = 0, stderr = "" } = answers[command];',
    "  console.log(stdout);",
    "  if (stderr) console.error(stderr);",
    "  process.exitCode = status;",
    "} else process.exitCode = 99;",
    "",
  ].join("\n");
}

// The launcher picks its targets from /proc/self/maps. Point it at a file that
// maps the glibc loader, or at a missing file for macOS, so that any host
// simulates either platform.
function launcherFor(dir: string, simulated: string) {
  let maps = join(dir, "missing-maps");
  if (simulated === linux) {
    maps = join(dir, "maps");
    write(maps, "7f0000000000-7f0000001000 r--p 00000000 00:00 0 /lib64/ld-linux-x86-64.so.2\n");
  }
  return launcher.replaceAll("/proc/self/maps", maps);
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
  // smoke.sh takes the target as an argument, and the launcher simulates it.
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
  const bin = launcherFor(dir, simulated);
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
    "bin/swarmready": [bin, 0o755],
    "bin/swarmready-evidence": [bin, 0o755],
    "dist/cli.js": [fallbackCli(answers.node)],
    "dist/evidence/index.js": ["export const createEvidenceStore = () => {};\n"],
  });
  pack(dir, `swarm-ax-swarmready-tools-${simulated}-${version}.tgz`, {
    "package.json": [JSON.stringify({ name: `@swarm-ax/swarmready-tools-${simulated}`, version })],
    "bin/swarmready": [nativeShim(answers.native), 0o755],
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
    // On Linux the native binary answers worktree, even when Node would fail.
    { name: "native inventory without Node", answers: { node: { inventory: discovery } } },
    ...(
      [
        ["usage error", error("WORKTREE_USAGE", 2)],
        ["stale gate index", error("WORKTREE_GATE_INDEX")],
        ["build checkout read", error("COMMAND_FAILED")],
        ["discovery failure", discovery],
        ["unsupported platform", error("UNSUPPORTED_PLATFORM")],
        ["error without a code", noCode],
        ["ok with exit 1", { ...ok, status: 1 }],
      ] as const
    ).map(([name, inventory]): Case => ({
      name: "inventory " + name,
      answers: { native: { inventory } },
      fails: ["native", "inventory"],
    })),
    {
      name: "contract ok with exit 1 and stderr",
      answers: { native: { contract: { ...ok, status: 1, stderr: "noise" } } },
      fails: ["native", "contract"],
    },
    {
      name: "contract ok with stderr",
      answers: { native: { contract: { ...ok, stderr: "noise" } } },
      fails: ["native", "contract"],
    },
    {
      name: "fallback contract stale gate index",
      answers: { node: { contract: error("WORKTREE_GATE_INDEX") } },
      fails: ["fallback", "contract"],
    },
    // #614: on macOS Node answers worktree in native mode, without a notice.
    { name: "darwin good", answers: {}, target: darwin },
    {
      name: "darwin worktree without the native binary",
      answers: { native: { contract: error("COMMAND_FAILED"), inventory: discovery } },
      target: darwin,
    },
    ...(
      [
        ["discovery failure", discovery],
        ["build checkout read", error("COMMAND_FAILED")],
        ["usage error", error("WORKTREE_USAGE", 2)],
        ["error without a code", noCode],
        ["ok with exit 1", { ...ok, status: 1 }],
        ["ok with stderr", { ...ok, stderr: "noise" }],
      ] as const
    ).map(([name, inventory]): Case => ({
      name: "darwin Node inventory " + name,
      answers: { node: { inventory } },
      target: darwin,
      fails: ["native", "inventory"],
    })),
    {
      name: "darwin Node contract discovery failure",
      answers: { node: { contract: discovery } },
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
