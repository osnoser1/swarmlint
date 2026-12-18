import assert from "node:assert/strict";
import { test } from "node:test";

import { pinId, runId, uuidv7Generator } from "./ids.ts";

const format = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const ms = (id: string) => Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);

function assertIncreasing(ids: string[]) {
  for (const [index, id] of ids.entries()) {
    assert.match(id, format);
    if (index > 0) assert.ok((ids[index - 1] ?? "") < id, ids[index - 1] + " >= " + id);
  }
}

void test("IDs within one millisecond sort strictly increasing", () => {
  const next = uuidv7Generator();
  const now = Date.UTC(2026, 11, 17);
  const ids = Array.from({ length: 10_000 }, () => next(now));
  assertIncreasing(ids);
  assert.ok(ids.every((id) => ms(id) === now));
});

void test("a clock that goes backwards never yields a smaller ID", () => {
  const next = uuidv7Generator();
  const now = Date.UTC(2026, 11, 17);
  const ids = [next(now), next(now - 1), next(now - 60_000), next(now), next(now + 1)];
  assertIncreasing(ids);
  assert.deepEqual(ids.map(ms), [now, now, now, now, now + 1]);
});

void test("counter overflow advances the timestamp instead of wrapping", () => {
  const now = Date.UTC(2026, 11, 17);
  const next = uuidv7Generator(undefined, { lastMs: now, counter: 2 ** 42 - 2 });
  const ids = [next(now), next(now), next(now)];
  assertIncreasing(ids);
  assert.equal(ids[0]?.slice(14, 23), "7fff-bfff");
  assert.deepEqual(ids.map(ms), [now, now + 1, now + 1]);
});

void test("a new millisecond seeds the counter with its top bit clear", () => {
  const next = uuidv7Generator(() => new Uint8Array(16).fill(0xff));
  assert.equal(next(Date.UTC(2026, 11, 17)).slice(14, 23), "77ff-bfff");
  assert.equal(next(Date.UTC(2026, 11, 17)).slice(14, 23), "7800-8000");
});

void test("pin and run IDs keep their documented formats", () => {
  const host = "0123456789abcdef0123456789abcdef";
  const now = Date.UTC(2026, 11, 17, 8, 9, 10, 11);
  assert.match(pinId(host, now), /^[0-9a-f-]{36}-01234567$/u);
  assert.match(runId(host, now), /^20261217T080910Z-[0-9a-f-]{36}-01234567$/u);
});
