import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../line-headroom.ts", import.meta.url));

await test("advises once per changed source at or above 90% of its configured limit", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const write = (file: string, contents: string) => writeFileSync(path.join(cwd, file), contents);
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    return result.stderr;
  };

  git("init", "-q");
  write(".gitignore", "ignored.ts\n");
  write("unchanged.ts", "// unchanged\n".repeat(20));
  write("edited.ts", "// old\n");
  write("removed.ts", "// removed\n".repeat(20));
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const runWithLimit = () => run("--base", "origin/main", "--max", "10");
  assert.equal(run(), "");

  write("below.ts", "// short\r\n".repeat(8));
  write("ignored.ts", "// ignored\n".repeat(20));
  write("notes.md", "notes\n".repeat(20));
  symlinkSync("unchanged.ts", path.join(cwd, "link.ts"));
  rmSync(path.join(cwd, "removed.ts"));
  assert.equal(runWithLimit(), "");

  write("edited.ts", "// exact\r\n".repeat(9));
  git("add", "edited.ts");
  write("added.mts", "// long\n".repeat(10) + "// no trailing newline");
  const lines = runWithLimit().trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /^added\.mts: .*11\/10 lines.*Split by responsibility/u);
  assert.match(lines[1] ?? "", /^edited\.ts: .*9\/10 lines.*Split by responsibility/u);

  write("added.mts", "// exact under the preset\n".repeat(360));
  assert.match(run(), /^added\.mts: .*360\/400 lines.*Split by responsibility[^\n]*\n$/u);
});
