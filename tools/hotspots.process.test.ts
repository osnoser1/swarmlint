import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCommand } from "./git.ts";

const cli = fileURLToPath(new URL("../packages/swarmready/src/hotspots/cli.ts", import.meta.url));

async function fixture(t: TestContext): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "swarmready-hotspots-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  function git(args: string[], date = "2026-01-04T04:00:00Z"): void {
    execFileSync("git", args, {
      cwd,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  }

  async function commit(day: string, hour: string, files: string[]): Promise<void> {
    const contents: Record<string, string> = {
      "items.yaml": `- id: item-${day}-${hour}\n`,
      "src/index.ts": `export * from "./module-${day}-${hour}.js";\n`,
      "items.json": `[\n  { "path": "item-${day}-${hour}" }\n]\n`,
      "pretty.json": JSON.stringify([{ id: `item-${day}-${hour}` }], null, 2),
      "nested.json": `[\n  ["${day} ${hour}"]\n]\n`,
      "brackets.yml": `value:\n  [${day}, ${hour}]\n`,
      ".github/actions/example/action.yml": `runs:\n  steps:\n    - id: compare\n      run: |\n        [[ ${day} = ${hour} ]]\n`,
      ".github/workflows/validate.yml": `jobs:\n  test:\n    steps:\n      - run: |\n          [[ -n "${day} ${hour}" ]]\n`,
      "settings.json": JSON.stringify({ updated: `${day} ${hour}` }),
    };
    for (const file of files) {
      await writeFile(join(cwd, file), contents[file] ?? `${day} ${hour}\n`);
    }
    git(["add", "--all"]);
    git(
      ["commit", "--allow-empty", "-q", "-m", `change ${day} ${hour}`],
      `2026-01-${day}T${hour}:00:00Z`,
    );
  }

  git(["init", "-q", "-b", "trunk"]);
  git(["config", "user.name", "Fixture"]);
  git(["config", "user.email", "noreply@example.invalid"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["config", "core.hooksPath", ".git/no-hooks"]);
  await mkdir(join(cwd, "src"));
  await mkdir(join(cwd, ".github", "workflows"), { recursive: true });
  await mkdir(join(cwd, ".github", "actions", "example"), { recursive: true });
  await writeFile(join(cwd, ".gitattributes"), "generated.txt linguist-generated=true\n");
  const shared = [
    "registry.ts",
    "src/index.ts",
    "items.yaml",
    "items.json",
    "pretty.json",
    "lint-baseline.json",
  ];
  const ordinary = [
    ".github/workflows/validate.yml",
    "ordinary\nname.ts",
    "settings.json",
    "workspace.test.ts",
    "nested.json",
    "brackets.yml",
    ".github/actions/example/action.yml",
    "pnpm-lock.yaml",
    "package-lock.json",
    "yarn.lock",
    "bun.lockb",
    "Cargo.lock",
    "go.sum",
    "generated.txt",
  ];
  await commit("01", "00", ["spaced.ts", ...ordinary]);
  await commit("04", "00", ["spaced.ts", ...shared, ...ordinary]);
  git(["switch", "-q", "-c", "feature"]);
  await commit("04", "01", ["feature.ts", ...shared]);
  await commit("04", "02", ["feature.ts", ...shared]);
  await commit("04", "03", ["feature.ts", ...shared]);
  git(["switch", "-q", "trunk"]);
  git(["merge", "--no-ff", "-q", "feature", "-m", "merge feature"]);
  await commit("04", "05", ["spaced.ts", ...shared, ...ordinary]);
  await commit("04", "06", ["scratch.ts", ...shared, ...ordinary]);
  await rm(join(cwd, "scratch.ts"));
  await commit("04", "07", ["items.yaml", ...ordinary]);
  await commit("04", "08", ["settings.json"]);
  await commit("04", "09", ["settings.json"]);
  git(["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
  git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
  git(["switch", "-q", "feature"]);
  await writeFile(join(cwd, "scratch.ts"), "untracked");

  return cwd;
}

await test("reports first-parent bursts and prioritizes shared edit points", async (t) => {
  const cwd = await fixture(t);
  const check = (args: string[], workingDir = cwd) =>
    runCommand(process.execPath, [cli, ...args], workingDir);
  const advisory = check([]);
  assert.equal(advisory.status, 0, advisory.stderr);
  assert.equal(advisory.stderr, "");
  const lines = advisory.stdout.trimEnd().split("\n");
  assert.equal(lines[0]?.startsWith('"settings.json": 6 commits'), true);
  for (const name of ["nested.json", "brackets.yml", ".github/actions/example/action.yml"]) {
    assert.match(
      lines.find((line) => line.startsWith(JSON.stringify(name))) ?? "",
      /If independent items/u,
    );
  }
  for (const name of [
    "pnpm-lock.yaml",
    "package-lock.json",
    "yarn.lock",
    "bun.lockb",
    "Cargo.lock",
    "go.sum",
    "generated.txt",
  ]) {
    assert.equal(
      lines.some((line) => line.startsWith(JSON.stringify(name))),
      false,
      name,
    );
  }
  assert.match(advisory.stdout, /"items.json": 4 commits.*independently edited entries/u);
  assert.match(advisory.stdout, /"pretty.json": 4 commits.*independently edited entries/u);
  assert.ok(
    lines.findIndex((line) => line.startsWith('"items.json"')) <
      lines.findIndex((line) => line.startsWith('"workspace.test.ts"')),
  );
  assert.match(advisory.stdout, /"items.yaml": 5 commits/u);
  assert.match(advisory.stdout, /"lint-baseline.json": 4 commits.*one fragment per source file/u);
  assert.match(advisory.stdout, /"src\/index.ts": 4 commits.*import directly/u);
  assert.match(advisory.stdout, /"workspace.test.ts": 4 commits.*responsibility/u);
  assert.match(
    advisory.stdout,
    /"\.github\/workflows\/validate.yml": 4 commits[^\n]*If independent items/u,
  );
  assert.equal(check(["--blocking"]).status, 1);
  assert.deepEqual(check(["--interval-hours", "1", "--min-touches", "5", "--blocking"]), {
    status: 0,
    stdout: "",
    stderr: "",
  });
  assert.equal(check(["--limit", "3"]).stdout, "");
  assert.equal(check(["--ref", "trunk"]).stdout, advisory.stdout);
  assert.equal(check([], join(cwd, "src")).stdout, advisory.stdout);
  assert.equal(check(["--min-touches", "2"]).stdout.includes("scratch.ts"), false);
  assert.equal(check(["--min-touches", "3"]).stdout.includes("spaced.ts"), false);
  assert.equal(check(["--ref=--all"]).status, 2);
  assert.equal(check(["--limit", "0"]).status, 2);
});

await test("rejects a window that includes a shallow first-parent boundary", async (t) => {
  const full = await fixture(t);
  const shallow = await mkdtemp(join(tmpdir(), "swarmready-hotspots-shallow-"));
  t.after(() => rm(shallow, { recursive: true, force: true }));
  const clone = runCommand(
    "git",
    ["clone", "--quiet", "--branch", "trunk", "--depth", "2", pathToFileURL(full).href, shallow],
    full,
  );
  assert.equal(clone.status, 0, clone.stderr);

  const check = (cwd: string, limit: string) =>
    runCommand(
      process.execPath,
      [cli, "--ref", "trunk", "--limit", limit, "--min-touches", "1"],
      cwd,
    );
  const complete = check(full, "1");
  assert.equal(complete.status, 0, complete.stderr);
  assert.deepEqual(check(shallow, "1"), complete);
  for (const limit of ["2", "3"]) {
    const incomplete = check(shallow, limit);
    assert.equal(incomplete.status, 2);
    assert.equal(incomplete.stdout, "");
    assert.match(incomplete.stderr, /^swarmready-hotspots: [^\n]*git fetch --deepen=<n>[^\n]*\n$/u);
  }
});
