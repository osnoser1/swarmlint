import assert from "node:assert/strict";
import { test } from "node:test";

import { allowedMedia, databaseUris, paths, signatures } from "../../test/guard-fixtures.ts";
import {
  composePolicies,
  createCoreSensitivityPolicy,
  createSensitivityPolicy,
  EVIDENCE_RESTRICTED,
} from "./index.ts";

const policy = createCoreSensitivityPolicy();

function inspect(chunks: Uint8Array[]) {
  const inspector = policy.inspector("artifact.txt");
  for (const chunk of chunks) inspector.update(chunk);
  return inspector.finish();
}

for (const [ruleId, positive, negative] of paths) {
  void test(`path ${positive}`, () => {
    const result = policy.inspectPath(positive);
    assert.equal(result.ok ? undefined : result.ruleId, ruleId);
    assert.deepEqual(policy.inspectPath(negative), { ok: true });
  });
}

for (const [ruleId, positive, negative, atStart] of signatures) {
  void test(`signature ${ruleId} ${JSON.stringify(positive.trimStart())}`, () => {
    const signature = Buffer.from(positive, "latin1");
    const prefix = atStart ? Buffer.alloc(0) : Buffer.from(" ".repeat(16 * 1024 - 1));
    const bytes = Buffer.concat([prefix, signature]);
    for (const split of [0, 1, signature.length - 1, signature.length]) {
      const offset = prefix.length + split;
      const result = inspect([bytes.subarray(0, offset), bytes.subarray(offset)]);
      assert.equal(result.ok ? undefined : result.ruleId, ruleId);
    }
    assert.deepEqual(inspect([Buffer.from(negative, "latin1")]), { ok: true });
    if (atStart) {
      assert.deepEqual(inspect([Buffer.from("x"), signature]), { ok: true });
    }
  });
}

for (const [expected, uri] of databaseUris) {
  void test(`database URI ${expected} ${JSON.stringify(uri)}`, () => {
    const bytes = Buffer.from(uri, "latin1");
    const direct = inspect([bytes]);
    assert.equal(
      direct.ok ? "accept" : direct.ruleId,
      expected === "accept" ? "accept" : "content.database-uri",
    );
    // Split the value at the window edge, including inside a possible placeholder.
    for (let split = 1; split <= bytes.length; split++) {
      const prefix = Buffer.alloc(16 * 1024 - split, 32);
      assert.deepEqual(inspect([prefix, bytes.subarray(0, split), bytes.subarray(split)]), direct);
    }
  });
}

void test("refuses a possible variable prefix when the URI start would leave the overlap", () => {
  const uri = "postgres://host/" + "a".repeat(4096) + "?password=${DB_PASSWORD";
  const prefix = Buffer.alloc(16 * 1024 - uri.length, 32);
  const result = inspect([prefix, Buffer.from(uri), Buffer.from("}suffix")]);
  assert.equal(result.ok ? undefined : result.ruleId, "content.database-uri");
});

for (const [extension, header] of allowedMedia) {
  void test(`allows ${extension} files and magic`, () => {
    const path = "visual." + extension;
    assert.deepEqual(policy.inspectPath(path), { ok: true });
    const inspector = policy.inspector(path);
    inspector.update(Buffer.from(header, "latin1"));
    assert.deepEqual(inspector.finish(), { ok: true });
  });
}

void test("a partial dump marker at a window boundary does not invent a word boundary", () => {
  const marker = "-- MySQL dump";
  const chunk = Buffer.from(" ".repeat(16 * 1024 - marker.length) + marker);
  assert.deepEqual(inspect([chunk, Buffer.from("ster")]), { ok: true });
  assert.equal(inspect([chunk]).ok, false);
});

void test("refuses Office and Playwright archives with unpacking guidance", () => {
  for (const result of [
    policy.inspectPath("report.xlsx"),
    policy.inspectPath("playwright/trace.zip"),
    inspect([Buffer.from("PK\x03\x04")]),
  ]) {
    assert.equal(result.ok, false);
    assert.equal(result.alternative, "Unpack the archive and put the files uncompressed.");
    assert.equal(result.version, 1);
  }
});

void test("scans late signatures and accepts a large file in bounded windows", () => {
  const chunk = Buffer.alloc(2 * 1024 * 1024, 32);
  let maxWindow = 0;
  const consumer = createSensitivityPolicy({
    pathRules: [],
    contentRules: [
      {
        id: "consumer.measure-window",
        matches(window) {
          maxWindow = Math.max(maxWindow, window.length);
          return false;
        },
      },
    ],
  });
  const inspector = composePolicies(policy, consumer).inspector("large.txt");
  for (let i = 0; i < 16; i++) inspector.update(chunk);
  assert.equal(inspector.finish().ok, true);
  assert.equal(maxWindow, 20 * 1024);
  const late = policy.inspector("large.txt");
  late.update(chunk);
  late.update(Buffer.from("-- PostgreSQL database cluster dump"));
  assert.equal(late.finish().ok, false);
});

void test("core refusals survive composition and consumer rules can refuse paths and content", () => {
  const consumer = createSensitivityPolicy({
    pathRules: [{ id: "consumer.path", matches: (path) => path.endsWith(".custom") }],
    contentRules: [
      {
        id: "consumer.text",
        alternative: "Replace the private marker.",
        matches: (window) => window.includes("consumer marker"),
      },
    ],
  });
  const combined = composePolicies(policy, consumer);
  for (const [path, rule] of [
    [".env", "path.env"],
    ["file.custom", "consumer.path"],
  ] as const) {
    const result = combined.inspectPath(path);
    assert.equal(result.ok ? undefined : result.ruleId, rule);
  }
  const inspector = combined.inspector("file.txt");
  inspector.update(Buffer.from("consumer "));
  inspector.update(Buffer.from("marker"));
  const result = inspector.finish();
  assert.equal(result.ok, false);
  assert.equal(result.ruleId, "consumer.text");
  assert.equal(result.alternative, "Replace the private marker.");
  const core = combined.inspector("file.txt");
  core.update(Buffer.from("PGDMP"));
  assert.equal(core.finish().ok, false);
});

void test("the same policy returns context-free decisions with a stable refusal code", () => {
  assert.equal(EVIDENCE_RESTRICTED, "EVIDENCE_RESTRICTED");
  assert.deepEqual(policy.inspectPath("stage/bad.sql"), {
    ok: false,
    version: 1,
    file: "stage/bad.sql",
    ruleId: "path.database",
    alternative: "Drop the file from the submission or keep it ephemeral in the worktree.",
  });
  assert.deepEqual(policy.inspector("stage/bad.sql").finish(), policy.inspectPath("stage/bad.sql"));
});

void test("rejects known binary magic on update and remembers the decision", () => {
  const inspector = composePolicies(
    policy,
    createSensitivityPolicy({ pathRules: [], contentRules: [] }),
  ).inspector("partial.bin");
  assert.equal(inspector.update(Buffer.from("PGD")), undefined);
  const early = inspector.update(Buffer.from("MP"));
  assert.ok(early);
  assert.equal(early.ruleId, "content.postgres-binary");
  assert.equal(inspector.update(Buffer.from("more")), early);
  assert.equal(inspector.finish(), early);
});

void test("detects SQLite sidecars by magic when a copy drops the sidecar suffix", () => {
  const cases = [
    ["\xd9\xd5\x05\xf9\x20\xa1\x63\xd7", "content.sqlite-journal"],
    ["\x37\x7f\x06\x82", "content.sqlite-wal"],
    ["\x37\x7f\x06\x83", "content.sqlite-wal"],
  ] as const;
  const file = "captured/Cookies";
  assert.equal(policy.inspectPath(file).ok, true);
  for (const [header, ruleId] of cases) {
    const refusal = policy.inspector(file).update(Buffer.from(header, "latin1"));
    assert.ok(refusal);
    assert.equal(refusal.file, file);
    assert.equal(refusal.ruleId, ruleId);
  }
});

void test("rules provide recovery tailored to the restricted material", () => {
  const encrypted = inspect([Buffer.from("\n-----BEGIN PGP MESSAGE-----")]);
  assert.equal(encrypted.ok, false);
  assert.equal(
    encrypted.alternative,
    "Keep the encrypted file ephemeral or submit sanitized, unencrypted files.",
  );
  const credentials = inspect([Buffer.from("postgresql://u:secret@db/app")]);
  assert.equal(credentials.ok, false);
  assert.equal(
    credentials.alternative,
    "Redact the database credentials and submit the sanitized file.",
  );
});

void test("preserves the first consumer refusal returned on update", () => {
  const refusal = {
    ok: false,
    version: 1,
    file: "output",
    ruleId: "consumer.early",
    alternative: "Drop the marker.",
  } as const;
  const inspector = composePolicies(policy, {
    inspectPath: () => ({ ok: true }),
    inspector: () => ({ update: () => refusal, finish: () => ({ ok: true }) }),
  }).inspector("output");
  assert.equal(inspector.update(Buffer.from("x")), refusal);
  assert.equal(inspector.update(Buffer.from("PGDMP")), refusal);
  assert.equal(inspector.finish(), refusal);
});

void test("applies the configured overlap to a bounded consumer regex", () => {
  const maxPatternBytes = 8;
  let maxWindow = 0;
  const consumer = createSensitivityPolicy({
    maxPatternBytes,
    pathRules: [],
    contentRules: [
      {
        id: "consumer.regex",
        matches(window) {
          maxWindow = Math.max(maxWindow, window.length);
          return /marker/iu.test(window);
        },
      },
    ],
  }).inspector("notes");
  consumer.update(Buffer.alloc(16 * 1024 - 3, 32));
  consumer.update(Buffer.from("MAR"));
  const refusal = consumer.update(Buffer.from("KER" + " ".repeat(16 * 1024 - 3)));
  assert.equal(maxWindow, 16 * 1024 + maxPatternBytes);
  assert.equal(refusal?.ruleId, "consumer.regex");
  assert.equal(consumer.finish(), refusal);
  assert.throws(
    () => createSensitivityPolicy({ pathRules: [], contentRules: [], maxPatternBytes: 0 }),
    RangeError,
  );
});

void test("disambiguates a parameter split after the percent sign", () => {
  const prefix = "INSERT INTO items VALUES (%";
  const first = Buffer.from(" ".repeat(16 * 1024 - prefix.length) + prefix);
  assert.deepEqual(inspect([first, Buffer.from("s)")]), { ok: true });
});
