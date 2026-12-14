import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { repositoryRoot, runCommand, type CommandResult } from "./git.ts";

const packageName = "@swarm-ax/swarmready";
const lint = ["run", "--silent", "lint", "--"];

function assertSuccess(result: CommandResult): void {
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

async function pack(cwd: string): Promise<string> {
  const packedTarball = process.env.SWARMREADY_PACK_TARBALL;
  if (packedTarball !== undefined && packedTarball !== "") {
    const archive = path.basename(packedTarball);
    await copyFile(packedTarball, path.join(cwd, archive));
    return archive;
  }
  assertSuccess(
    runCommand(
      "pnpm",
      ["--filter", packageName, "pack", "--pack-destination", cwd],
      repositoryRoot(),
    ),
  );
  const archives = (await readdir(cwd)).filter((file) => file.endsWith(".tgz"));
  assert.equal(archives.length, 1);
  const [archive] = archives;
  assert.ok(archive !== undefined);
  return archive;
}

async function configure(
  cwd: string,
  preset: string,
  respectEslintDisableDirectives = false,
): Promise<void> {
  await writeFile(
    path.join(cwd, ".oxlintrc.json"),
    JSON.stringify({
      extends: [`./node_modules/${packageName}/presets/${preset}.json`],
      options: { respectEslintDisableDirectives },
    }),
  );
}

async function verifySuppressionGuards(cwd: string, t: TestContext): Promise<void> {
  for (const respectEslint of [false, true]) {
    await configure(cwd, "base", respectEslint);
    for (const prefix of ["eslint", "oxlint"]) {
      await t.test(
        `blocks ${prefix} guard suppression with respectEslintDisableDirectives=${respectEslint}`,
        async (mode) => {
          const guards = "swarmready/no-policy-suppression, swarmready/require-suppression-reason";
          const policy = `${guards}, max-params -- legacy`;
          const otherPrefix = prefix === "eslint" ? "oxlint" : "eslint";
          const fn =
            "export const sum = (a: number, b: number, c: number, d: number, e: number): number => a + b + c + d + e;";
          const pair = `/* ${prefix}-disable */ // ${prefix}-disable-line`;
          const fixtures = {
            named: `/* ${prefix}-disable ${policy} */\n${fn}`,
            inline: `${fn} // ${prefix}-disable-line ${policy}`,
            next: `// ${prefix}-disable-next-line ${policy}\n${fn}`,
            chain: `/* ${prefix}-disable unicorn/no-abusive-eslint-disable -- migration */\n/* ${prefix}-disable */\n${fn}`,
            bare: `/* ${prefix}-disable*/\r\nexport {};`,
            justified: `/* ${prefix}-disable -- x */\r\nexport {};`,
            line: `export {}; // ${prefix}-disable-line\r\n`,
            pair: ` ${pair}\n${fn}\n`,
            pairNamed: ` /* ${prefix}-disable ${policy} */ // ${prefix}-disable-line ${policy}\n${fn}`,
            pairNext: ` /* ${prefix}-disable-next-line ${policy} */ // ${prefix}-disable-line\n${fn}`,
            pairMixed: ` /* ${prefix}-disable */ // ${otherPrefix}-disable-line\n${fn}`,
            pairBom: `\uFEFF${pair}\n${fn}`,
            pairShebang: `#!/usr/bin/env node\n ${pair}\n${fn}`,
            pairCrlf: ` ${pair}\r\n${fn}\r\n`,
            pairNoTrailingNewline: ` ${pair}\n${fn}`,
            pairLastLine: `${fn}\n ${pair}`,
            triple: `/* ${prefix}-disable-line */ ${pair}\n${fn}`,
          };
          for (const [name, fixture] of Object.entries(fixtures)) {
            await mode.test(name, async () => {
              await writeFile(path.join(cwd, `${name}.ts`), fixture);
              const result = runCommand("npm", [...lint, `${name}.ts`], cwd);
              const output = result.stdout + result.stderr;
              assert.equal(result.status, 1, `${name}: ${output}`);
              assert.doesNotMatch(output, /Error running JS plugin/u, name);
              assert.match(output, /swarmready\(no-policy-suppression\)/u, name);
              assert.match(output, /swarmready\(require-suppression-reason\)/u, name);
              if (name.startsWith("pair") || name === "triple") {
                const directives = name === "triple" ? 3 : 2;
                assert.equal(
                  output.match(/swarmready\(no-policy-suppression\)/gu)?.length,
                  directives,
                  output,
                );
                assert.equal(
                  output.match(/swarmready\(require-suppression-reason\)/gu)?.length,
                  directives,
                  output,
                );
              }
            });
          }
        },
      );
    }
  }
}

function verifyPackedAgentGuard(cwd: string): void {
  const guard = path.join(cwd, "node_modules", ".bin", "swarmready-agent-guard");
  const allowedGuard = runCommand(
    guard,
    [],
    cwd,
    `${JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "gh pr checks 12" },
    })}\n`,
  );
  assertSuccess(allowedGuard);
  assert.equal(allowedGuard.stdout + allowedGuard.stderr, "");

  const blockedGuard = runCommand(
    guard,
    [],
    cwd,
    `${JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "pkill -x sleep" },
    })}\n`,
  );
  assert.equal(blockedGuard.status, 2, blockedGuard.stdout + blockedGuard.stderr);
  assert.equal(blockedGuard.stdout, "");
  assert.match(
    blockedGuard.stderr,
    /^Blocked "pkill -x sleep"\. Shared host: stop only a process you started with kill <recorded-pid> or kill -- -<owned-pgid>\.\n$/u,
  );
}

if (process.env.SWARMREADY_PACK_IT === "1") {
  await test("the npm tarball supplies working Oxlint presets to a separate consumer", async (t) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-pack-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const archive = await pack(cwd);
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({
        name: "swarmready-pack-fixture",
        private: true,
        type: "module",
        scripts: { lint: "oxlint --format=agent" },
        dependencies: {
          [packageName]: `file:./${archive}`,
          oxlint: "1.97.0",
          "@oxlint/plugins": "1.97.0",
          tsrs: "7.1.0-rc.3",
        },
      }),
    );
    await writeFile(
      path.join(cwd, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true },
      }),
    );
    assertSuccess(
      runCommand("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], cwd),
    );

    verifyPackedAgentGuard(cwd);

    await writeFile(
      path.join(cwd, "bad.ts"),
      [
        "// eslint-disable-next-line no-alert",
        "export const bad = 1 == Number(1);",
        "process.kill(-1);",
        "",
      ].join("\n"),
    );
    await writeFile(path.join(cwd, "clean.ts"), "export const clean = 1 === Number(1);\n");

    await writeFile(path.join(cwd, "blanket.ts"), "/* eslint-disable */\nexport {};\n");

    for (const preset of ["base", "node-cli"]) {
      await configure(cwd, preset);
      const result = runCommand("npm", [...lint, "bad.ts"], cwd);
      const output = result.stdout + result.stderr;
      assert.equal(result.status, 1, output);
      assert.match(output, /swarmready\(require-suppression-reason\)/u);
      assert.match(output, /eslint\(eqeqeq\)/u);
      assert.equal(
        output.includes("swarmready(no-direct-process-group-signals)"),
        preset === "node-cli",
        output,
      );

      const blanket = runCommand("npm", [...lint, "blanket.ts"], cwd);
      const blanketOutput = blanket.stdout + blanket.stderr;
      assert.equal(blanket.status, 1, blanketOutput);
      assert.doesNotMatch(blanketOutput, /Error running JS plugin/u);
      assert.match(blanketOutput, /swarmready\(no-policy-suppression\)/u);
      assert.match(blanketOutput, /swarmready\(require-suppression-reason\)/u);

      assertSuccess(runCommand("npm", [...lint, "clean.ts"], cwd));
    }

    await verifySuppressionGuards(cwd, t);
  });
}
