import assert from "node:assert/strict";
import { test } from "node:test";

import { checkDocVersions } from "./check.ts";

await test("documentation pins cannot exceed the package version", () => {
  const check = (pin: string) =>
    checkDocVersions(
      [
        {
          pathname: "docs/adopt.md",
          contents: Buffer.from(`npm install @swarm-ax/swarmready@${pin}\n`),
        },
      ],
      "0.3.0",
    );
  assert.deepEqual(check("0.3.0"), []);
  assert.deepEqual(check("0.2.0"), []);
  assert.deepEqual(check("99.0.0"), [
    "docs/adopt.md:1: swarmready-check(doc-version): pin 99.0.0 exceeds package version 0.3.0; use a valid version at or below 0.3.0.",
  ]);
  assert.equal(check("1.02.0").length, 1);
});

await test("semantic versions compare prereleases and ignore build metadata", () => {
  const files = (pin: string) => [
    {
      pathname: "packages/swarmready/README.md",
      contents: Buffer.from(`npm install @swarm-ax/swarmready@${pin}`),
    },
  ];
  assert.deepEqual(checkDocVersions(files("1.0.0-rc.2+build"), "1.0.0"), []);
  assert.equal(checkDocVersions(files("1.0.0"), "1.0.0-rc.2").length, 1);
  assert.equal(checkDocVersions(files("1.0.0-rc.10"), "1.0.0-rc.2").length, 1);
  assert.equal(checkDocVersions(files("1.0.0-01"), "1.0.0").length, 1);
});
