import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const plugin = fileURLToPath(new URL("../index.ts", import.meta.url));
const oxlint = fileURLToPath(
  new URL("../../../../node_modules/oxlint/bin/oxlint", import.meta.url),
);

type Harness = {
  valid: (name: string, source: string) => void;
  invalid: (name: string, source: string, message: string) => void;
  expectValid: (source: string) => void;
  expectInvalid: (source: string, message: string, report?: "diagnostic" | "plugin-error") => void;
};

export function ruleHarness(
  rule: string,
  options?: unknown,
  respectEslintDisableDirectives = false,
): Harness {
  const id = `swarmready/${rule}`;
  function run(source: string): { status: number | null; output: string } {
    const folder = mkdtempSync(join(tmpdir(), "swarmready-oxlint-"));
    const config = join(folder, ".oxlintrc.json");
    const fixture = join(folder, "fixture.ts");
    try {
      writeFileSync(
        config,
        JSON.stringify({
          jsPlugins: [plugin],
          categories: { correctness: "off" },
          options: { respectEslintDisableDirectives },
          rules: { [id]: options === undefined ? "error" : ["error", options] },
        }),
      );
      writeFileSync(fixture, source);
      const result = spawnSync(
        process.execPath,
        [oxlint, "--format=agent", "--threads=1", "--config", config, fixture],
        { cwd: folder, encoding: "utf8" },
      );
      if (result.error !== undefined) throw result.error;
      return { status: result.status, output: result.stdout + result.stderr };
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  }

  function expectValid(source: string): void {
    const { status, output } = run(source);
    assert.equal(status, 0, output);
    assert.equal(output, "");
  }

  function expectInvalid(
    source: string,
    message: string,
    report?: "diagnostic" | "plugin-error",
  ): void {
    const { status, output } = run(source);
    assert.equal(status, 1, output);
    assert.ok(output.includes(`swarmready(${rule})`) || output.includes(id), output);
    assert.ok(output.includes(message), output);
    if (report === "diagnostic") assert.doesNotMatch(output, /Error running JS plugin/u);
    if (report === "plugin-error") assert.match(output, /Error running JS plugin/u);
  }

  return {
    valid: (name, source) => void test(name, () => expectValid(source)),
    invalid: (name, source, message) => void test(name, () => expectInvalid(source, message)),
    expectValid,
    expectInvalid,
  };
}
