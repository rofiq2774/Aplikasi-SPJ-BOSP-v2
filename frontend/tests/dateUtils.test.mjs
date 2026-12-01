import test from "node:test";
import assert from "node:assert/strict";

import { parseTanggalToDate } from "../src/dateUtils.mjs";

test("parses ISO dates used by the production API", () => {
  const date = parseTanggalToDate("2026-07-20");

  assert.equal(date.getFullYear(), 2026);
  assert.equal(date.getMonth(), 6);
  assert.equal(date.getDate(), 20);
});

test("continues parsing day-first dates", () => {
  const date = parseTanggalToDate("20-07-2026");

  assert.equal(date.getFullYear(), 2026);
  assert.equal(date.getMonth(), 6);
  assert.equal(date.getDate(), 20);
});

test("rejects malformed or impossible dates", () => {
  assert.equal(parseTanggalToDate("2026-13-40"), null);
  assert.equal(parseTanggalToDate("not-a-date"), null);
});
