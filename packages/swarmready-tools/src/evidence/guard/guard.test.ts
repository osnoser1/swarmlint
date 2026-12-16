import assert from "node:assert/strict";
import { test } from "node:test";

import { composePolicies, createCoreSensitivityPolicy, createSensitivityPolicy } from "./index.ts";

const context = { repo: "example", producer: "test" };
const policy = createCoreSensitivityPolicy(context);

const paths = [
  ["path.env", "nested/.ENV.local", "nested/env.local"],
  ["path.secrets", "nested/.secrets/token", "nested/.secrets-example/token"],
  ...["key", "pem", "p12", "pfx", "jks", "keystore"].map((ext) => [
    "path.private-key",
    "nested/file." + ext,
    "nested/file." + ext + ".txt",
  ]),
  ...["PG_VERSION", "pg_wal", "WiredTiger", "mongod.lock"].map((name) => [
    "path.database",
    "nested/" + name,
    "nested/" + name + ".txt",
  ]),
  ["path.database", "nested/pg_wal/0001", "nested/pg_wal-doc/0001"],
  ...["sqlite", "sqlite3", "sqlite-wal", "sqlite-shm", "db-wal", "dump", "bak", "sql", "bson"].map(
    (ext) => ["path.database", "nested/file." + ext, "nested/" + ext + ".txt"],
  ),
  ...["zip", "tar", "gz", "bz2", "xz", "zst", "7z", "rar", "age", "gpg"].map((ext) => [
    "path.opaque",
    "nested/file." + ext,
    "nested/file." + ext + ".txt",
  ]),
  ...[
    "docx",
    "docm",
    "dotx",
    "dotm",
    "xlsx",
    "xlsm",
    "xlsb",
    "xltx",
    "xltm",
    "xlam",
    "pptx",
    "pptm",
    "potx",
    "potm",
    "ppsx",
    "ppsm",
    "ppam",
  ].map((ext) => ["path.opaque", "report." + ext, "report." + ext + ".txt"]),
] as const;

const signatures = [
  ["content.postgres-binary", "PGDMP", "xPGDMP", true],
  ["content.sqlite", "SQLite format 3\0", "xSQLite format 3\0", true],
  ["content.archive.zip", "PK\x03\x04", "PK\x03\x05", true],
  ["content.archive.zip", "PK\x05\x06", "PK\x05\x00", true],
  ["content.archive.zip", "PK\x07\x08", "PK\x07\x00", true],
  ["content.archive.tar", " ".repeat(257) + "ustar\0", " ".repeat(256) + "ustar\0", true],
  ["content.archive.tar", " ".repeat(257) + "ustar ", " ".repeat(257) + "ustarb", true],
  ["content.archive.gzip", "\x1f\x8b\x08", "\x1f\x8b\x00", true],
  ["content.archive.bzip2", "BZh9", "BZh0", true],
  ["content.archive.xz", "\xfd7zXZ\0", "\xfd7zXY\0", true],
  ["content.archive.zstd", "\x28\xb5\x2f\xfd", "\x28\xb5\x2f\xfc", true],
  ["content.archive.zstd", "\x5f\x2a\x4d\x18", "\x60\x2a\x4d\x18", true],
  ["content.archive.7zip", "7z\xbc\xaf\x27\x1c", "7z\xbc\xaf\x27\x00", true],
  ["content.archive.rar", "Rar!\x1a\x07\x00", "Rar!\x1a\x07\x02", true],
  ["content.archive.rar", "Rar!\x1a\x07\x01\x00", "Rar!\x1a\x07\x01\x02", true],
  ["content.archive.age", "age-encryption.org/v1\n", "age-encryption.org/v10\n", true],
  [
    "content.archive.age",
    "-----BEGIN AGE ENCRYPTED FILE-----",
    "-----END AGE ENCRYPTED FILE-----",
    true,
  ],
  [
    "content.archive.openpgp",
    "-----BEGIN PGP MESSAGE-----",
    "-----BEGIN PGP PUBLIC KEY BLOCK-----",
    true,
  ],
  ["content.archive.openpgp", "\x84\x0c\x03", "\x84\x0c\x02", true],
  ["content.archive.openpgp", "\xc3\xff\x00\x00\x01\x00\x04", "\xc3\xff\x00\x00\x01\x00\x02", true],
  ["content.postgres-dump", "-- PostgreSQL database dump", "-- PostgreSQL database backup", false],
  [
    "content.postgres-dump",
    "-- PostgreSQL database cluster dump",
    "-- PostgreSQL database cluster backup",
    false,
  ],
  ["content.mysql-dump", "-- MySQL dump 10.13", "-- MySQL backup", false],
  [
    "content.sql-copy",
    'COPY public.items ("value")\nFROM stdin;',
    "COPY public.items TO stdout;",
    false,
  ],
  ["content.sql-insert", "INSERT INTO items (x) VALUES (", "INSERT INTO items SELECT x", false],
  [
    "content.sql-insert",
    'insert into "odd;table" values (',
    "INSERT INTO items DEFAULT VALUES;",
    false,
  ],
  ["content.database-uri", "postgresql://demo:p%40ss@example/db", "postgresql://example/db", false],
  [
    "content.database-uri",
    "mongodb+srv://demo:p%40ss@example/db",
    "https://demo:pass@example/db",
    false,
  ],
  ["content.database-uri", "redis://:token@example/0", "redis://example/0", false],
  [
    "content.pem-private-key",
    "-----BEGIN ENCRYPTED PRIVATE KEY-----",
    "-----BEGIN PUBLIC KEY-----",
    false,
  ],
  [
    "content.pem-private-key",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "-----BEGIN CERTIFICATE-----",
    false,
  ],
  ["content.pem-private-key", "-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----", false],
] as const;

const allowedMedia = [
  ["png", "\x89PNG\r\n\x1a\n"],
  ["jpeg", "\xff\xd8\xff\xe0"],
  ["webp", "RIFF\x18\0\0\0WEBP"],
  ["gif", "GIF89a"],
  ["mp4", "\0\0\0\x18ftypmp42"],
  ["webm", "\x1a\x45\xdf\xa3"],
  ["pdf", "%PDF-1.7\n"],
] as const;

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
  });
}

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
    assert.match(result.nextAction, /^# Unpack the archive and put the files uncompressed\./u);
    assert.equal(result.code, "EVIDENCE_SENSITIVE_REFUSED");
    assert.equal(result.version, 1);
  }
});

void test("scans late signatures and accepts a large file in bounded windows", () => {
  const chunk = Buffer.alloc(2 * 1024 * 1024, 32);
  let maxWindow = 0;
  const consumer = createSensitivityPolicy(
    {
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
    },
    context,
  );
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
  const consumer = createSensitivityPolicy(
    {
      pathRules: [{ id: "consumer.path", matches: (path) => path.endsWith(".custom") }],
      contentRules: [
        { id: "consumer.text", matches: (window) => window.includes("consumer marker") },
      ],
    },
    context,
  );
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
  assert.equal(result.ok ? undefined : result.ruleId, "consumer.text");
  const core = combined.inspector("file.txt");
  core.update(Buffer.from("PGDMP"));
  assert.equal(core.finish().ok, false);
});

void test("refusal supplies a shell-quoted manual override for one source file", () => {
  const policy = createCoreSensitivityPolicy({
    repo: "example' repo",
    producer: "example producer",
    sourcePath: () => "-a'$HOME.sql",
  });
  const result = policy.inspectPath("stage/bad.sql");
  assert.equal(result.ok, false);
  assert.equal(result.file, "stage/bad.sql");
  assert.match(result.nextAction, /^# Drop the file/u);
  assert.equal(
    result.nextAction.split("\n")[1],
    String.raw`swarmready evidence put './-a'\''$HOME.sql' --repo 'example'\'' repo' --producer 'example producer' --allow-sensitive --reason "<why>"`,
  );
  assert.equal(policy.inspector("stage/bad.sql").finish().ok, false);
});
