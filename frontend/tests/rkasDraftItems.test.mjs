import test from "node:test";
import assert from "node:assert/strict";
import {
  appendMissingDraftRkasBaseItems,
  buildDraftRkasExcelRows,
  clearLegacyDraftRkasSourceExplanation,
  draftRkasDuplicateKey,
  draftRkasSourceItemKey,
  findDraftRkasBaseItemBySourceId,
  hasDraftRkasPriceChange,
  hasDraftRkasDuplicate,
  reconcileDeletedDraftRkasItemsAfterSync,
} from "../src/rkasDraftItems.mjs";

test("builds Draft RKAS Excel rows with 12 monthly volumes", () => {
  const items = [
    {
      master_barang_arkas_id: 1,
      activity_name: "Kegiatan Uji",
      explanation: "Penjelasan",
      kode_rekening: "5.1.02.01",
      nama_barang: "Nama Lama",
      nama_barang_custom: "Nama Baru",
      satuan: "paket",
      unit_price: 12500,
      monthly_volumes: [1, 2, ...Array(10).fill(0)],
    },
    {
      master_barang_arkas_id: 2,
      is_removed: true,
      monthly_volumes: Array(12).fill(1),
    },
  ];

  const rows = buildDraftRkasExcelRows(
    items,
    (item) => Boolean(item.is_removed),
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0]["Nama Kegiatan"], "Kegiatan Uji");
  assert.equal(rows[0]["Nama Barang/Jasa sesuai ARKAS"], "Nama Lama");
  assert.equal(rows[0]["Nama Barang/Jasa Custom"], "Nama Baru");
  assert.equal(rows[0]["Volume Jan"], 1);
  assert.equal(rows[0]["Volume Feb"], 2);
  assert.equal(rows[0]["Harga Satuan"], 12500);
  assert.equal(rows[0]["Harga"], 37500);
});

test("adds newly synced RKAS rows without replacing saved draft rows", () => {
  const savedRow = { name: "Kegiatan tersimpan", monthly_volumes: [4] };
  const savedBase = { id: "saved" };
  const newBase = { id: "new" };

  const result = appendMissingDraftRkasBaseItems(
    [savedRow],
    [savedBase, newBase],
    (item) => (item === savedRow ? savedBase : null),
    (items) => items.map((item) => ({ name: item.id, _base_item: item })),
  );

  assert.equal(result.addedCount, 1);
  assert.equal(result.items[0], savedRow);
  assert.deepEqual(result.items[1], { name: "new", _base_item: newBase });
});

test("does not re-add a base row already represented by a saved draft", () => {
  const baseItem = { id: "saved" };
  const savedRow = { _base_item: baseItem, monthly_volumes: Array(12).fill(0) };

  const result = appendMissingDraftRkasBaseItems(
    [savedRow],
    [baseItem],
    (item) => item._base_item,
    (items) => items,
  );

  assert.equal(result.addedCount, 0);
  assert.deepEqual(result.items, [savedRow]);
});

test("duplicate identity ignores explanation but preserves BKU row types", () => {
  const item = {
    activity_name: "Kegiatan",
    explanation: "Penjelasan awal",
    nama_barang: "Barang",
    satuan: "paket",
    unit_price: 100,
  };

  assert.equal(
    draftRkasDuplicateKey(item),
    draftRkasDuplicateKey({ ...item, explanation: "Penjelasan berbeda" }),
  );
  assert.notEqual(
    draftRkasDuplicateKey(item),
    draftRkasDuplicateKey({ ...item, has_bku_realization: true }),
  );
  assert.notEqual(
    draftRkasDuplicateKey(item),
    draftRkasDuplicateKey({ ...item, has_bku_remainder: true }),
  );
});

test("RKAS source fallback identity ignores explanation", () => {
  const item = {
    activity_code: "03.03.19",
    activity_name: "Pelaksanaan Lomba",
    account_code: "5.1.02.02",
    id_barang: "barang-1",
    unit: "peserta didik",
    unit_price: 25000,
    annual_volume: 10,
    annual_amount: 250000,
    description: "Penjelasan awal",
  };

  assert.equal(
    draftRkasSourceItemKey(item),
    draftRkasSourceItemKey({
      ...item,
      description: "Penjelasan berbeda",
    }),
  );
  assert.notEqual(
    draftRkasSourceItemKey(item),
    draftRkasSourceItemKey({ ...item, unit_price: 50000 }),
  );
});

test("matches a saved Draft row to its RKAS source item ID", () => {
  const baseItems = [{ item_id: "rkas-1" }, { item_id: "rkas-2" }];

  assert.equal(
    findDraftRkasBaseItemBySourceId(
      { source_item_id: "rkas-2" },
      baseItems,
    ),
    baseItems[1],
  );
  assert.equal(
    findDraftRkasBaseItemBySourceId({ source_item_id: "missing" }, baseItems),
    null,
  );
  assert.equal(findDraftRkasBaseItemBySourceId({}, baseItems), null);
});

test("detects a Draft unit price that differs from its RKAS source", () => {
  assert.equal(hasDraftRkasPriceChange(12500, 10000), true);
  assert.equal(hasDraftRkasPriceChange(10000, 10000), false);
  assert.equal(hasDraftRkasPriceChange(null, 0), false);
});

test("clears legacy ARKAS descriptions but keeps user mapping text", () => {
  assert.equal(
    clearLegacyDraftRkasSourceExplanation(
      "Penjelasan dari ARKAS",
      "Penjelasan dari ARKAS",
    ),
    "",
  );
  assert.equal(
    clearLegacyDraftRkasSourceExplanation(
      "Pemetaan subkegiatan",
      "Penjelasan dari ARKAS",
    ),
    "Pemetaan subkegiatan",
  );
});

test("removed RKAS rows do not block an active duplicate", () => {
  const candidate = {
    master_barang_arkas_id: 1,
    activity_name: "Kegiatan",
    nama_barang: "Barang",
    satuan: "paket",
    unit_price: 100,
  };
  const removedItem = { ...candidate, _removed: true };
  const isRemoved = (item) => Boolean(item._removed);

  assert.equal(
    hasDraftRkasDuplicate([removedItem], candidate, isRemoved),
    false,
  );
  assert.equal(
    hasDraftRkasDuplicate([candidate], candidate, isRemoved),
    true,
  );
});

test("reactivates a removed source row after sync and preserves draft text", () => {
  const base = {
    monthly_volumes: [4, ...Array(11).fill(0)],
    has_bku_realization: false,
    has_bku_remainder: false,
  };
  const deletedItem = {
    is_removed: true,
    explanation: "Penjelasan Draft",
    unit_price: 150,
    monthly_volumes: Array(12).fill(0),
  };

  const result = reconcileDeletedDraftRkasItemsAfterSync(
    [deletedItem],
    () => base,
  );

  assert.equal(result.reactivatedCount, 1);
  assert.equal(result.removedCount, 0);
  assert.deepEqual(result.items[0].monthly_volumes, base.monthly_volumes);
  assert.equal(result.items[0].is_removed, false);
  assert.equal(result.items[0].explanation, "Penjelasan Draft");
  assert.equal(result.items[0].unit_price, 150);
});

test("reactivates only one deleted draft row per RKAS source", () => {
  const bases = {
    first: {
      monthly_volumes: [4, ...Array(11).fill(0)],
      has_bku_realization: false,
      has_bku_remainder: false,
    },
    second: {
      monthly_volumes: [6, ...Array(11).fill(0)],
      has_bku_realization: false,
      has_bku_remainder: false,
    },
  };
  const removedRows = ["first", "first", "second", "second"].map((source) => ({
    source,
    is_removed: true,
    monthly_volumes: Array(12).fill(0),
  }));

  const result = reconcileDeletedDraftRkasItemsAfterSync(
    removedRows,
    (item) => bases[item.source],
  );

  assert.equal(result.reactivatedCount, 2);
  assert.equal(result.removedCount, 2);
  assert.equal(result.items.length, 2);
  assert.deepEqual(
    result.items.map((item) => item._base_item),
    [bases.first, bases.second],
  );
});

test("keeps an existing active row instead of reactivating its deleted duplicate", () => {
  const base = {
    monthly_volumes: [4, ...Array(11).fill(0)],
    has_bku_realization: false,
    has_bku_remainder: false,
  };
  const activeRow = {
    monthly_volumes: [...base.monthly_volumes],
    is_removed: false,
  };
  const deletedRow = {
    monthly_volumes: Array(12).fill(0),
    is_removed: true,
  };

  const result = reconcileDeletedDraftRkasItemsAfterSync(
    [activeRow, deletedRow],
    () => base,
  );

  assert.equal(result.reactivatedCount, 0);
  assert.equal(result.removedCount, 1);
  assert.deepEqual(result.items, [activeRow]);
});

test("removes duplicate rows that were already reactivated by an earlier sync", () => {
  const base = {
    monthly_volumes: [4, ...Array(11).fill(0)],
    has_bku_realization: false,
    has_bku_remainder: false,
  };
  const activeRows = [
    { monthly_volumes: [...base.monthly_volumes] },
    { monthly_volumes: [...base.monthly_volumes] },
  ];

  const result = reconcileDeletedDraftRkasItemsAfterSync(
    activeRows,
    () => base,
  );

  assert.equal(result.reactivatedCount, 0);
  assert.equal(result.removedCount, 1);
  assert.deepEqual(result.items, [activeRows[0]]);
});

test("does not reactivate BKU-derived rows", () => {
  const base = {
    monthly_volumes: [4, ...Array(11).fill(0)],
    has_bku_realization: true,
  };

  const result = reconcileDeletedDraftRkasItemsAfterSync(
    [{ monthly_volumes: Array(12).fill(0) }],
    () => base,
  );

  assert.equal(result.reactivatedCount, 0);
  assert.equal(result.removedCount, 0);
  assert.deepEqual(result.items[0].monthly_volumes, Array(12).fill(0));
});

test("drops a removed draft row when its RKAS source no longer exists", () => {
  const result = reconcileDeletedDraftRkasItemsAfterSync(
    [
      {
        is_removed: true,
        monthly_volumes: Array(12).fill(0),
      },
      {
        is_removed: false,
        monthly_volumes: [1, ...Array(11).fill(0)],
      },
    ],
    () => null,
  );

  assert.equal(result.reactivatedCount, 0);
  assert.equal(result.removedCount, 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].is_removed, false);
});
