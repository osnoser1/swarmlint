import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { fingerprint } from "../shared/index.ts";
import { isolateEvidenceConfig } from "../test/evidence-env.ts";
import { sourceTime } from "./import.ts";
import {
  createEvidenceStore,
  runEvidenceCli,
  type ImportEntry,
  type ImportReport,
  type RepoEvidenceStore,
} from "./index.ts";

isolateEvidenceConfig();
const KEY = "example/project";
const DAY = 86400000;
const PEM = "-----BEGIN " + "PRIVATE KEY-----\nAAAA\n-----END " + "PRIVATE KEY-----\n";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "evidence-import-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "store");
  const source = join(dir, "source");
  mkdirSync(join(source, "run-a"), { recursive: true });
  writeFileSync(join(source, "run-a", "report.txt"), "report a");
  const store = createEvidenceStore({ root, quotas: { diskHeadroomBytes: 0 } });
  const repo = store.openRepo(KEY);
  const base = join(root, "v2/github.com", KEY);
  return { dir, root, source, store, repo, base };
}

function entry(name: string, createdAt: string, extra: Partial<ImportEntry> = {}): ImportEntry {
  return {
    sourceDigest: fingerprint(name),
    createdAt,
    producer: "legacy-import",
    base: "run-a",
    files: ["report.txt"],
    ...extra,
  };
}

function runs(base: string): string[] {
  return existsSync(join(base, "runs")) ? readdirSync(join(base, "runs")) : [];
}

function actions(report: ImportReport) {
  return report.entries.map(({ action }) => action);
}

async function apply(repo: RepoEvidenceStore, source: string, entries: ImportEntry[]) {
  return repo.import({ root: source, entries, apply: true });
}

void test("import is a dry run by default and writes nothing", async (t) => {
  const { repo, source, base } = fixture(t);
  const createdAt = new Date(Date.now() - DAY).toISOString();
  const report = await repo.import({ root: source, entries: [entry("a", createdAt)] });
  assert.equal(report.applied, false);
  assert.equal(report.changes, 0);
  assert.deepEqual(actions(report), ["import"]);
  const [row] = report.entries;
  assert.ok(row);
  assert.equal(row.createdAt, createdAt);
  assert.equal(row.runId, undefined);
  assert.deepEqual(runs(base), []);
  assert.equal(existsSync(join(base, "blobs")), false);
});

void test("apply keeps the source createdAt, records the digest, and repeats as a no-op", async (t) => {
  const { repo, source, base } = fixture(t);
  const createdAt = new Date(Date.now() - 3 * DAY).toISOString();
  const entries = [entry("a", createdAt, { extensions: { legacyPath: "run-a" } })];
  const first = await apply(repo, source, entries);
  assert.equal(first.changes, 1);
  assert.deepEqual(actions(first), ["import"]);
  const runId = first.entries[0]?.runId ?? "";
  const manifest = JSON.parse(readFileSync(join(base, "runs", runId, "manifest.json"), "utf8")) as {
    createdAt: string;
    import: { sourceDigest: string; importedAt: string };
    extensions: unknown;
    source: { worktree: unknown; initialChangeRequest: unknown };
  };
  assert.equal(manifest.createdAt, createdAt);
  assert.ok(manifest.import.importedAt > createdAt);
  assert.equal(manifest.import.sourceDigest, fingerprint("a"));
  assert.deepEqual(manifest.extensions, { legacyPath: "run-a" });
  assert.equal(manifest.source.worktree, null);
  // The run ID and day bucket follow the bounded time, not the publish time.
  assert.ok(runId.startsWith(createdAt.slice(0, 10).replaceAll("-", "")));
  assert.ok(existsSync(join(base, "links/by-day", createdAt.slice(0, 10), runId + ".json")));
  assert.ok(existsSync(join(base, "links/import", fingerprint("a"), runId + ".json")));
  assert.equal((await repo.query({ since: createdAt })).runs[0]?.createdAt, createdAt);

  const second = await apply(repo, source, entries);
  assert.equal(second.changes, 0);
  assert.deepEqual(actions(second), ["skip-duplicate"]);
  assert.equal(second.entries[0]?.runId, runId);
  assert.deepEqual(runs(base), [runId]);
});

void test("idempotency follows the source digest, not the path", async (t) => {
  const { repo, source } = fixture(t);
  mkdirSync(join(source, "run-b"));
  writeFileSync(join(source, "run-b", "other.txt"), "report b");
  const createdAt = new Date(Date.now() - DAY).toISOString();
  assert.equal((await apply(repo, source, [entry("a", createdAt)])).changes, 1);
  const next = await apply(repo, source, [
    entry("a", createdAt, { base: "run-b", files: ["other.txt"] }),
    entry("b", createdAt),
    entry("b", createdAt),
  ]);
  assert.deepEqual(actions(next), ["skip-duplicate", "import", "skip-duplicate"]);
  assert.equal(next.changes, 1);
  assert.match(next.entries[2]?.reason ?? "", /Duplicate of entry 1/u);
});

void test("createdAt is never in the future and never earlier than the source time", async (t) => {
  const { repo, source, base } = fixture(t);
  const now = Date.now();
  const future = new Date(now + 60000).toISOString();
  const entries = [
    entry("future", future),
    entry("zoneless", "2026-01-01T00:00:00"),
    entry("epoch", "1969-12-31T23:59:59Z"),
    entry("garbage", "yesterday"),
  ];
  for (const report of [
    await repo.import({ root: source, entries }),
    await apply(repo, source, entries),
  ]) {
    assert.deepEqual(actions(report), ["reject", "reject", "reject", "reject"]);
    assert.match(report.entries[0]?.reason ?? "", /later than the import/u);
    assert.ok(
      report.entries.every(
        (row) => row.code === "EVIDENCE_INVALID_INPUT" && row.nextAction !== undefined,
      ),
    );
  }
  assert.deepEqual(runs(base), []);
  // Digits past the millisecond round up, never down.
  assert.equal(
    sourceTime("2026-01-01T00:00:00.1231Z", now),
    Date.parse("2026-01-01T00:00:00.124Z"),
  );
  assert.equal(
    sourceTime("2026-01-01T00:00:00.1230Z", now),
    Date.parse("2026-01-01T00:00:00.123Z"),
  );
  assert.equal(sourceTime("2026-01-01T05:30:00+05:30", now), Date.parse("2026-01-01T00:00:00Z"));
});

void test("an entry past retention imports as immediately prunable", async (t) => {
  const { repo, source, base } = fixture(t);
  writeFileSync(join(source, "run-a", "fresh.txt"), "fresh");
  const old = new Date(Date.now() - 100 * DAY).toISOString();
  const recent = new Date(Date.now() - DAY).toISOString();
  const entries = [entry("old", old), entry("recent", recent, { files: ["fresh.txt"] })];
  const preview = await repo.import({ root: source, entries });
  assert.deepEqual(
    preview.entries.map((row) => [row.prunable, row.expiresAt]),
    [
      [true, new Date(Date.parse(old) + 14 * DAY).toISOString()],
      [false, new Date(Date.parse(recent) + 14 * DAY).toISOString()],
    ],
  );
  const applied = await apply(repo, source, entries);
  assert.deepEqual(
    applied.entries.map((row) => row.prunable),
    [true, false],
  );
  const pruned = await repo.prune({ apply: true });
  assert.equal(pruned.removedRuns, 1);
  assert.deepEqual(runs(base), [applied.entries[1]?.runId]);
  // A pruned import is still recognized by its digest.
  const again = await apply(repo, source, entries);
  assert.deepEqual(actions(again), ["skip-duplicate", "skip-duplicate"]);
  assert.equal(again.changes, 0);
  assert.match(again.entries[0]?.reason ?? "", /prune has since removed/u);
});

void test("a change request links the run and sets its retention", async (t) => {
  const { repo, source, base } = fixture(t);
  // Unlinked, the run would expire 14 days after creation; an open request keeps it 21.
  const createdAt = new Date(Date.now() - 10 * DAY).toISOString();
  const report = await apply(repo, source, [entry("a", createdAt, { changeRequest: "PR-012" })]);
  const [row] = report.entries;
  assert.ok(row?.runId !== undefined);
  assert.ok(existsSync(join(base, "links/change-request/pr-12", row.runId + ".json")));
  assert.equal(row.expiresAt, new Date(Date.parse(createdAt) + 21 * DAY).toISOString());
  assert.equal(row.prunable, false);
});

void test("links store the target bytes and keep the link kind", async (t) => {
  const { repo, source, base } = fixture(t);
  mkdirSync(join(source, "pool"));
  writeFileSync(join(source, "pool", "blob"), "pooled bytes");
  const createdAt = new Date(Date.now() - DAY).toISOString();
  const links = [{ path: "logs/pooled.txt", target: "../../pool/blob" }];
  const report = await apply(repo, source, [entry("a", createdAt, { links })]);
  const runId = report.entries[0]?.runId ?? "";
  assert.equal(
    readFileSync(join(base, "runs", runId, "files/logs/pooled.txt"), "utf8"),
    "pooled bytes",
  );
  const manifest = JSON.parse(readFileSync(join(base, "runs", runId, "manifest.json"), "utf8")) as {
    files: Array<{ path: string; kind: string; target?: string }>;
  };
  assert.deepEqual(
    manifest.files.map(({ path, kind, target }) => [path, kind, target]),
    [
      ["logs/pooled.txt", "link", "../../pool/blob"],
      ["report.txt", "file", undefined],
    ],
  );
  assert.equal((await repo.verify(runId)).valid, true);
});

void test("a link whose target is missing or outside the root is rejected and not stored", async (t) => {
  const { dir, repo, source, base } = fixture(t);
  writeFileSync(join(dir, "outside.txt"), "outside");
  symlinkSync(join(dir, "outside.txt"), join(source, "escape"));
  const createdAt = new Date(Date.now() - DAY).toISOString();
  const cases = [
    ["missing", "../missing.txt", /Missing link target/u],
    ["absolute", join(dir, "outside.txt"), /outside the root/u],
    ["relative", "../../outside.txt", /outside the root/u],
    ["symlink", "../escape", /outside the root/u],
    ["directory", "..", /not a regular file/u],
  ] as const;
  const entries = cases.map(([name, target]) =>
    entry(name, createdAt, { files: [], links: [{ path: "linked.txt", target }] }),
  );
  for (const report of [
    await repo.import({ root: source, entries }),
    await apply(repo, source, entries),
  ]) {
    assert.deepEqual(
      actions(report),
      cases.map(() => "reject"),
    );
    for (const [i, [, , reason]] of cases.entries()) {
      const row = report.entries[i];
      assert.ok(row);
      assert.equal(row.code, "EVIDENCE_INVALID_INPUT");
      assert.match(row.reason ?? "", reason);
      assert.match(row.nextAction ?? "", /inside /u);
    }
    assert.equal(report.changes, 0);
  }
  assert.deepEqual(runs(base), []);
  assert.equal(existsSync(join(base, "links/import")), false);
});

void test("files and links pass the same guard and size cap as put", async (t) => {
  const { repo, source, base } = fixture(t);
  writeFileSync(join(source, "run-a", "key.txt"), PEM);
  writeFileSync(join(source, ".env"), "TOKEN=fixture");
  writeFileSync(join(source, "run-a", "large.txt"), "x".repeat(256));
  const createdAt = new Date(Date.now() - DAY).toISOString();
  const only = (name: string, extra: Partial<ImportEntry>) =>
    entry(name, createdAt, { files: [], ...extra });
  const entries = [
    only("file-content", { files: ["key.txt"] }),
    only("link-content", { links: [{ path: "notes.txt", target: "key.txt" }] }),
    only("link-source", { links: [{ path: "notes.txt", target: "../.env" }] }),
    only("link-key", { links: [{ path: ".env", target: "report.txt" }] }),
    only("link-size", { links: [{ path: "notes.txt", target: "large.txt" }] }),
  ];
  const expected = [
    "EVIDENCE_RESTRICTED",
    "EVIDENCE_RESTRICTED",
    "EVIDENCE_RESTRICTED",
    "EVIDENCE_RESTRICTED",
    "EVIDENCE_RUN_TOO_LARGE",
  ];
  for (const applyMode of [false, true]) {
    const report = await repo.import({ root: source, entries, apply: applyMode, maxBytes: 128 });
    assert.deepEqual(
      report.entries.map((row) => row.code),
      expected,
    );
  }
  assert.deepEqual(runs(base), []);
});

void test("concurrent imports of one source publish one run", async (t) => {
  const { repo, source, base } = fixture(t);
  const createdAt = new Date(Date.now() - DAY).toISOString();
  const reports = await Promise.all([
    apply(repo, source, [entry("a", createdAt)]),
    apply(repo, source, [entry("a", createdAt)]),
  ]);
  assert.equal(reports[0].changes + reports[1].changes, 1);
  assert.equal(runs(base).length, 1);
  assert.deepEqual(actions(await apply(repo, source, [entry("a", createdAt)])), ["skip-duplicate"]);
});

void test("reconcile restores a missing import pointer", async (t) => {
  const { repo, source, base } = fixture(t);
  const createdAt = new Date(Date.now() - DAY).toISOString();
  const runId = (await apply(repo, source, [entry("a", createdAt)])).entries[0]?.runId ?? "";
  rmSync(join(base, "links/import"), { recursive: true });
  assert.ok((await repo.reconcile({ apply: true })).repairedPointers >= 1);
  assert.ok(existsSync(join(base, "links/import", fingerprint("a"), runId + ".json")));
});

void test("entry and option errors", async (t) => {
  const { repo, source } = fixture(t);
  const createdAt = new Date(Date.now() - DAY).toISOString();
  const report = await repo.import({
    root: source,
    entries: [
      entry("x", createdAt, { sourceDigest: "ABC" }),
      entry("y", createdAt, { producer: "Bad Name" }),
      entry("z", createdAt, { base: ".." }),
      entry("w", createdAt, { files: [] }),
      entry("v", createdAt, { files: ["missing.txt"] }),
      null as unknown as ImportEntry,
    ],
  });
  assert.deepEqual(
    report.entries.map((row) => row.code),
    [
      "EVIDENCE_INVALID_INPUT",
      "EVIDENCE_USAGE",
      "EVIDENCE_INVALID_INPUT",
      "EVIDENCE_INVALID_INPUT",
      "EVIDENCE_INVALID_INPUT",
      "EVIDENCE_INVALID_INPUT",
    ],
  );
  await assert.rejects(repo.import({ root: join(source, "missing"), entries: [] }), {
    code: "EVIDENCE_INVALID_INPUT",
  });
});

void test("the CLI prints the plan and applies only with --apply", async (t) => {
  const { dir, root, source } = fixture(t);
  process.env.AGENT_EVIDENCE_ROOT = root;
  t.after(() => delete process.env.AGENT_EVIDENCE_ROOT);
  const file = join(dir, "entries.json");
  const createdAt = new Date(Date.now() - DAY).toISOString();
  writeFileSync(file, JSON.stringify([entry("a", createdAt), entry("bad", "tomorrow")]));
  const args = ["import", "--repo", KEY, "--root", source, "--entries", file];
  const config = { quotas: { diskHeadroomBytes: 0 } };
  const dry = await runEvidenceCli(args, { config });
  assert.equal(dry.exitCode, 0);
  assert.equal(dry.envelope.command, "swarmready evidence import");
  const data = dry.envelope.data as ImportReport;
  assert.deepEqual([data.applied, data.changes, actions(data)], [false, 0, ["import", "reject"]]);
  for (const expected of [1, 0]) {
    const result = await runEvidenceCli([...args, "--apply"], { config });
    assert.equal((result.envelope.data as ImportReport).changes, expected);
  }
  writeFileSync(file, "{}");
  const invalid = await runEvidenceCli(args, { config });
  assert.equal(invalid.exitCode, 2);
  assert.match(invalid.envelope.error?.message ?? "", /JSON array/u);
  const missing = await runEvidenceCli(["import", "--repo", KEY, "--entries", file], { config });
  assert.equal(missing.exitCode, 2);
});
