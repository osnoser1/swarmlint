import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../line-headroom.ts", import.meta.url));

function fixture(t: import("node:test").TestContext): string {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-config-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(cwd, "base.ts"), "// base\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  mkdirSync(path.join(cwd, "src"));
  writeFileSync(path.join(cwd, "src/a.ts"), "// line\n".repeat(20));
  return cwd;
}

await test("normalizes leading dot segments in override files and exclusions", (t) => {
  const cwd = fixture(t);
  const run = () =>
    spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd, encoding: "utf8" });
  const config = (files: string[], excludeFiles?: string[]) =>
    JSON.stringify({
      rules: { "max-lines": "off" },
      overrides: [
        {
          files,
          ...(excludeFiles === undefined ? {} : { excludeFiles }),
          rules: { "max-lines": ["error", 10] },
        },
      ],
    });
  writeFileSync(path.join(cwd, ".oxlintrc.json"), config(["./src/*.ts"]));
  assert.match(run().stderr, /^src\/a\.ts: .*20\/10 lines/mu);
  writeFileSync(path.join(cwd, ".oxlintrc.json"), config(["./src/*.ts"], ["./src/*.ts"]));
  assert.equal(run().stderr, "");
  writeFileSync(path.join(cwd, ".oxlintrc.json"), config(["./src/*.ts"], ["././src/*.ts"]));
  assert.match(run().stderr, /^src\/a\.ts: .*20\/10 lines/mu);
  writeFileSync(path.join(cwd, "a.ts"), "// line\n".repeat(20));
  writeFileSync(path.join(cwd, ".oxlintrc.json"), config(["./*.ts"]));
  const rootOnly = run().stderr;
  assert.match(rootOnly, /^a\.ts: .*20\/10 lines/mu);
  assert.doesNotMatch(rootOnly, /src\/a\.ts/u);
  writeFileSync(path.join(cwd, ".oxlintrc.json"), config(["././src/*.ts"]));
  assert.equal(run().stderr, "");
  rmSync(path.join(cwd, ".oxlintrc.json"));
  writeFileSync(path.join(cwd, "regular.json"), config(["./src/*.ts"]));
  symlinkSync("regular.json", path.join(cwd, ".oxlintrc.json"));
  assert.match(run().stderr, /^src\/a\.ts: .*20\/10 lines/mu);
});

await test("stays silent when inherited configuration has no line limit", (t) => {
  const cwd = fixture(t);
  writeFileSync(path.join(cwd, "base.json"), JSON.stringify({ rules: { "no-empty": "error" } }));
  writeFileSync(path.join(cwd, ".oxlintrc.json"), JSON.stringify({ extends: ["./base.json"] }));
  const result = spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

await test("does not block on a FIFO config, including inherited files", (t) => {
  if (process.platform === "win32") return;
  const cwd = fixture(t);
  execFileSync("mkfifo", [path.join(cwd, "fifo.json")]);
  const config = path.join(cwd, ".oxlintrc.json");
  symlinkSync("fifo.json", config);
  const run = () =>
    spawnSync(process.execPath, [script, "--base", "HEAD"], {
      cwd,
      encoding: "utf8",
      // Match the gate's ten-minute hang guard without imposing a short runtime deadline.
      timeout: 10 * 60 * 1000,
    });
  let result = run();
  assert.equal(result.error, undefined, "root FIFO blocked line-headroom");
  assert.match(result.stderr, /could not read Oxlint configuration/u);
  rmSync(config);
  writeFileSync(config, JSON.stringify({ extends: ["./fifo.json"] }));
  result = run();
  assert.equal(result.error, undefined, "inherited FIFO blocked line-headroom");
  assert.match(result.stderr, /could not read Oxlint configuration/u);
});
