import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

const cli = fileURLToPath(
  new URL("../packages/swarmready/src/config-ratchet/cli.ts", import.meta.url),
);
const config = ".oxlintrc.json";
const allowlist = ".swarmready/config-ratchet/.oxlintrc.json";
const protectedRule = "eslint/max-params";
const guard = "swarmready/no-policy-suppression";
const quiet = { status: 0, stdout: "", stderr: "" };
type Files = Record<string, string | object>;

function git(cwd: string, ...args: string[]): void {
  assert.deepEqual(runCommand("git", args, cwd), quiet);
}

async function commit(cwd: string, files: Files): Promise<void> {
  for (const [name, contents] of Object.entries(files)) {
    const file = join(cwd, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof contents === "string" ? contents : JSON.stringify(contents));
  }
  git(cwd, "add", ".");
  git(
    cwd,
    "-c",
    "user.email=noreply@example.invalid",
    "-c",
    "user.name=Test",
    "commit",
    "-qm",
    "fixture",
  );
}

async function repository(t: TestContext, base: Files): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "config-ratchet-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-qb", "main");
  await commit(cwd, base);
  git(cwd, "switch", "-qc", "change");
  return cwd;
}

function check(cwd: string, ...args: string[]) {
  return runCommand(process.execPath, [cli, "--base", "main", ...args], cwd);
}

void test("reports weakening in inherited rules, overrides, ignores and the protected list", async (t) => {
  const cwd = await repository(t, {
    [config]: { extends: ["policy/shared.json"], ignorePatterns: ["dist/**"] },
    "policy/shared.json": {
      rules: {
        "max-params": ["deny", 4],
        complexity: 2,
        [guard]: ["error", { rules: [protectedRule, { rule: "eslint/complexity" }] }],
      },
      overrides: [{ files: ["existing/**"], rules: { "max-params": "off" } }],
      ignorePatterns: ["unused/**"],
    },
  });
  await commit(cwd, {
    [config]: {
      extends: ["policy/shared.json"],
      ignorePatterns: ["dist/**", "src/new/**"],
      overrides: [{ files: ["src/new/**"], rules: { [protectedRule]: [0] } }],
    },
    "policy/shared.json": {
      rules: { [protectedRule]: "warn", [guard]: ["deny", { rules: [protectedRule] }] },
      overrides: [{ files: ["existing/**"], rules: { [protectedRule]: "allow" } }],
      ignorePatterns: ["still-unused/**"],
    },
  });
  const { status, stdout, stderr } = check(cwd);
  assert.equal(status, 1, stderr);
  assert.equal(stdout, "");
  const lines = stderr.trimEnd().split("\n");
  assert.equal(lines.length, 5);
  for (const [kind, detail] of [
    ["rule", '"eslint/max-params","warn"'],
    ["rule", '"eslint/complexity","unset"'],
    ["override", '"eslint/max-params","off"'],
    ["ignore", '"src/new/**"'],
    ["protected", '"eslint/complexity"'],
  ] as const) {
    assert.equal(
      lines.filter((line) => line.includes(`["${kind}",`) && line.includes(detail)).length,
      1,
    );
  }
  assert.ok(
    lines.every((line) => line.includes("reviewed configuration") && line.includes(allowlist)),
  );
});

void test("passes comments, preset inheritance, ordinary edits, and stronger policy", async (t) => {
  const cwd = await repository(t, {
    [config]: `{ // JSONC is supported by Oxlint
      "extends": ["./node_modules/@swarm-ax/swarmready/presets/node-cli.json", "./policy.json"],
      "ignorePatterns": ["dist/**",],
      "overrides": [{ "files": ["b/**", "a/**"], "rules": { "max-params": 0 } }],
    }`,
    "policy.json": { rules: { "max-params": "deny" } },
  });
  await commit(cwd, {
    [config]: {
      extends: ["./node_modules/@swarm-ax/swarmready/presets/node-cli.json", "./policy.json"],
      rules: { [protectedRule]: 2, "eslint/no-console": "off" },
      overrides: [{ files: ["a/**", "b/**"], rules: { [protectedRule]: "allow" } }],
    },
    "policy.json": { rules: { [protectedRule]: "warn", [guard]: "deny" } },
  });
  assert.deepEqual(check(cwd), quiet);
});

void test("allows a first config but fails when an existing config is removed", async (t) => {
  const cwd = await repository(t, { README: "first commit" });
  await commit(cwd, { [config]: {} });
  assert.deepEqual(check(cwd), quiet);
  git(cwd, "branch", "-f", "main", "HEAD");
  await rm(join(cwd, config));
  git(
    cwd,
    "-c",
    "user.email=noreply@example.invalid",
    "-c",
    "user.name=Test",
    "commit",
    "-qam",
    "remove config",
  );
  const result = check(cwd);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /^.*Restore[^\n]+\n$/u);
});

void test("an added exception fragment approves one exact change", async (t) => {
  const cwd = await repository(t, {
    [config]: { rules: { [protectedRule]: "error" } },
    [`${allowlist}/old.json`]: { change: ["rule", protectedRule, "warn"], reason: "Old approval." },
  });
  await commit(cwd, { [config]: { rules: { [protectedRule]: "warn" } } });
  assert.equal(check(cwd).status, 1);
  await commit(cwd, {
    [`${allowlist}/legacy-api.json`]: {
      change: ["rule", protectedRule, "warn"],
      reason: "Keep the published callback signature during migration.",
    },
  });
  assert.deepEqual(check(cwd), quiet);
  await commit(cwd, { [config]: { rules: { [protectedRule]: "off" } } });
  const result = check(cwd);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\["rule","eslint\/max-params","off"\]/u);
});

void test("a shallow checkout without its base prints a fetch command", async (t) => {
  const cwd = await repository(t, { [config]: {} });
  await commit(cwd, { [config]: { ignorePatterns: ["generated/**"] } });
  const shallow = join(cwd, "shallow");
  git(cwd, "clone", "-q", "--depth", "1", `file://${cwd}`, shallow);
  const result = check(shallow);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^.*git fetch --unshallow[^\n]+\n$/u);
});

void test("a custom config uses the merge base and literal scopes from each snapshot", async (t) => {
  const nested = "lint/project.json";
  const parent = "policy/base.json";
  const root = { extends: ["../policy/base.json", "../policy/other.json"] };
  const first = {
    rules: { [protectedRule]: "error" },
    overrides: [
      { files: ["src/**"], excludeFiles: ["src/api/**"], rules: { [protectedRule]: "off" } },
    ],
  };
  const cwd = await repository(t, {
    [nested]: root,
    [parent]: first,
    "policy/other.json": { rules: { [protectedRule]: "warn" } },
  });
  git(cwd, "switch", "-q", "main");
  await commit(cwd, { "policy/other.json": { rules: { [protectedRule]: "error" } } });
  git(cwd, "switch", "-q", "change");
  await commit(cwd, {
    [parent]: {
      ...first,
      overrides: [{ files: ["src/**"], rules: { [protectedRule]: "off" } }],
    },
  });
  const result = check(join(cwd, "lint"), "--config", nested);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr.trimEnd().split("\n").length, 1);
  assert.match(result.stderr, /\["override","eslint\/max-params","off",\["src\/\*\*"\],\[\]\]/u);
});

void test("reports removal of a scoped error and narrowing of scoped guard policy", async (t) => {
  const cwd = await repository(t, {
    [config]: {
      rules: { [guard]: ["error", { rules: ["no-console"] }] },
      overrides: [
        {
          files: ["src/**"],
          rules: {
            "no-console": "error",
            [guard]: ["error", { rules: ["no-console", protectedRule] }],
          },
        },
      ],
    },
  });
  await commit(cwd, {
    [config]: {
      rules: { [guard]: ["error", { rules: ["no-console"] }] },
      overrides: [{ files: ["src/**"], rules: { [guard]: ["error", { rules: ["no-console"] }] } }],
    },
  });
  const result = check(cwd);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\["override","eslint\/no-console","unset",\["src\/\*\*"\],\[\]\]/u);
  assert.match(result.stderr, /\["protected","eslint\/max-params",\["src\/\*\*"\],\[\]\]/u);
  assert.equal(result.stderr.trimEnd().split("\n").length, 2);
});

void test("unavailable extensions are actionable errors", async (t) => {
  const cwd = await repository(t, { [config]: {} });
  await commit(cwd, { [config]: { extends: ["./missing.json"] } });
  const result = check(cwd);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /^.*missing\.json.*Restore the tracked JSON file[^\n]*\n$/u);
});
