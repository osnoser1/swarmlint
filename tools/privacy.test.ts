import assert from "node:assert/strict";
import { test } from "node:test";

import fc from "fast-check";

import { checkPrivacyFiles } from "./privacy.ts";

await test("detects each generic privacy pattern and allows noreply addresses", () => {
  const cases: [string, string, RegExp][] = [
    ["home path", ["/", "home", "/", "alice", "/work/file"].join(""), /absolute home path/u],
    ["home path at end of line", ["/", "home", "/", "alice"].join(""), /absolute home path/u],
    [
      "home path before whitespace",
      ["/", "home", "/", "alice", " "].join(""),
      /absolute home path/u,
    ],
    ["macOS home path", ["/", "Users", "/", "alice", "/work/file"].join(""), /absolute home path/u],
    ["Windows home path", "C:\\Users\\alice\\work", /absolute home path/u],
    [
      "Windows home path at end of line",
      ["C:", "\\", "Users", "\\", "alice"].join(""),
      /absolute home path/u,
    ],
    ["email", ["person", "@", "example", ".", "com"].join(""), /email address/u],
    ["10/8", ["10", "1", "2", "3"].join("."), /private IPv4/u],
    ["172.16/12", ["172", "31", "2", "3"].join("."), /private IPv4/u],
    ["192.168/16", ["192", "168", "1", "2"].join("."), /private IPv4/u],
    ["local hostname", ["db", ".", "example", ".", "local"].join(""), /private hostname/u],
    ["internal hostname", ["db", ".", "example", ".", "internal"].join(""), /private hostname/u],
    ["lan hostname", ["db", ".", "example", ".", "lan"].join(""), /private hostname/u],
    [
      "hostname in URL path",
      ["https://", "db", ".", "internal", "/x"].join(""),
      /private hostname/u,
    ],
    ["hostname with port", ["http://", "printer", ".", "lan", ":80"].join(""), /private hostname/u],
    [
      "URL host with an inner private label",
      ["https://", "db", ".", "internal", ".example/x"].join(""),
      /private hostname/u,
    ],
    [
      "ssh URL host with an inner private label",
      ["ssh://", "git", ".", "lan", ".example.org/repo"].join(""),
      /private hostname/u,
    ],
    [
      "hostname at end of sentence",
      ["Connect to ", "printer", ".", "lan", "."].join(""),
      /private hostname/u,
    ],
    [
      "look-alike noreply domain",
      ["alice", "@", "example", ".", "noreply", ".", "com"].join(""),
      /email address/u,
    ],
    [
      "nested look-alike noreply domain",
      ["a", "@", "evil", ".", "noreply", ".", "example", ".", "com"].join(""),
      /email address/u,
    ],
  ];
  for (const [name, value, diagnostic] of cases) {
    const errors = checkPrivacyFiles([{ pathname: "fixture.txt", contents: Buffer.from(value) }]);
    assert.match(errors.join("\n"), diagnostic, name);
  }
  for (const address of [
    ["noreply", "@", "example", ".", "com"].join(""),
    ["12345+user", "@", "users", ".", "noreply", ".", "github", ".", "com"].join(""),
  ]) {
    assert.deepEqual(
      checkPrivacyFiles([{ pathname: "fixture.txt", contents: Buffer.from(address) }]),
      [],
    );
  }
});

await test("does not treat file extensions or slash paths as private hostnames", () => {
  const filenames = [
    ["tsconfig", ".", "local", ".", "json"].join(""),
    ["vite", ".", "internal", ".", "config"].join(""),
    ["dir/", "db", ".", "local"].join(""),
  ];
  for (const filename of filenames) {
    assert.deepEqual(
      checkPrivacyFiles([{ pathname: "fixture.txt", contents: Buffer.from(filename) }]),
      [],
    );
  }
});

await test("private term diagnostic never echoes the term", () => {
  const secretPlaceholder = "invented-private-placeholder";
  const errors = checkPrivacyFiles(
    [{ pathname: "fixture.txt", contents: Buffer.from(`value: ${secretPlaceholder}`) }],
    [secretPlaceholder],
  );
  assert.equal(errors.length, 1);
  const [error] = errors;
  assert.ok(error !== undefined);
  assert.match(error, /private term/u);
  assert.doesNotMatch(error, new RegExp(secretPlaceholder, "u"));
});

await test("skips binary content and the LICENSE file", () => {
  const errors = checkPrivacyFiles([
    { pathname: "image.bin", contents: Buffer.from([0, 1, 2]) },
    {
      pathname: "LICENSE",
      contents: Buffer.from(
        [["/", "home", "/", "alice"].join(""), ["user", "@", "example", ".", "com"].join("")].join(
          " ",
        ),
      ),
    },
  ]);
  assert.deepEqual(errors, []);
});

await test("diagnostics redact generated private terms irrespective of casing", () => {
  fc.assert(
    fc.property(fc.stringMatching(/^[a-z0-9]{8,24}$/u), (suffix) => {
      const term = `invented-${suffix}`;
      const errors = checkPrivacyFiles(
        [{ pathname: "fixture.txt", contents: Buffer.from(`value: ${term.toUpperCase()}`) }],
        [term],
      );
      assert.deepEqual(errors, [
        'fixture.txt:1: swarmready-check(privacy): private term. Replace it with an anonymized reference ("a sibling repo").',
      ]);
    }),
    { seed: 20261213 },
  );
});
