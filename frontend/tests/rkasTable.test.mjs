import test from "node:test";
import assert from "node:assert/strict";
import {
  filterDraftRkasItems,
  getDraftRkasSearchPriority,
  getDraftRkasMenuPosition,
  matchesDraftRkasSearch,
  sortDraftRkasItems,
} from "../src/rkasTable.mjs";

test("matches every search keyword and ranks exact phrases first", () => {
  assert.equal(matchesDraftRkasSearch("  paket   buku ", ["Buku Paket"]), true);
  assert.equal(matchesDraftRkasSearch("paket pensil", ["Buku Paket"]), false);
  assert.equal(matchesDraftRkasSearch("cafe", ["Café"]), true);
  assert.equal(
    getDraftRkasSearchPriority("buku paket", ["Buku Paket"]),
    0,
  );
  assert.equal(getDraftRkasSearchPriority("buku paket", ["Paket Buku"]), 3);
});

test("positions a column menu inside viewport at bottom and side edges", () => {
  const menu = { width: 240, height: 420 };
  const viewport = { width: 1280, height: 720 };

  assert.deepEqual(
    getDraftRkasMenuPosition(
      { left: 212, right: 232, top: 620, bottom: 640 },
      menu,
      viewport,
    ),
    { left: 212, top: 197 },
  );
  assert.deepEqual(
    getDraftRkasMenuPosition(
      { left: 8, right: 28, top: 270, bottom: 290 },
      menu,
      viewport,
    ),
    { left: 8, top: 292 },
  );
});

test("filters by multiple selected columns and keeps blank values distinct", () => {
  const items = [
    { activity_name: "Lomba", explanation: "", unit_price: 0 },
    { activity_name: "Lomba", explanation: "PAI", unit_price: 100 },
    { activity_name: "Rapat", explanation: "PAI", unit_price: 100 },
  ];

  assert.deepEqual(
    filterDraftRkasItems(
      items,
      { 0: ["Lomba"], 1: [""] },
      () => 0,
    ).map(({ index }) => index),
    [0],
  );
  assert.deepEqual(
    filterDraftRkasItems(items, { 17: ["100"] }, () => 0).map(
      ({ index }) => index,
    ),
    [1, 2],
  );
});

test("sorts text columns without changing source row indexes", () => {
  const items = [
    { activity_name: "Zulu" },
    { activity_name: "Alpha" },
    { activity_name: "Alpha" },
  ];

  assert.deepEqual(
    sortDraftRkasItems(items, { columnIndex: 0, direction: "asc" }, () => 0).map(
      ({ index }) => index,
    ),
    [1, 2, 0],
  );
});

test("sorts monthly volumes and prices numerically in either direction", () => {
  const items = [
    { monthly_volumes: [10], unit_price: 150 },
    { monthly_volumes: [2], unit_price: 25 },
  ];

  assert.deepEqual(
    sortDraftRkasItems(items, { columnIndex: 4, direction: "asc" }, () => 0).map(
      ({ index }) => index,
    ),
    [1, 0],
  );
  assert.deepEqual(
    sortDraftRkasItems(items, { columnIndex: 17, direction: "desc" }, () => 0).map(
      ({ index }) => index,
    ),
    [0, 1],
  );
});

test("sorts total amounts using the supplied line amount calculation", () => {
  const items = [
    { monthly_volumes: [1], unit_price: 100 },
    { monthly_volumes: [5], unit_price: 40 },
    { monthly_volumes: [2], unit_price: 50 },
  ];
  const lineAmount = (item) =>
    item.monthly_volumes.reduce((sum, volume) => sum + volume, 0) *
    item.unit_price;

  assert.deepEqual(
    sortDraftRkasItems(
      items,
      { columnIndex: 18, direction: "asc" },
      lineAmount,
    ).map(({ index }) => index),
    [0, 2, 1],
  );
});
