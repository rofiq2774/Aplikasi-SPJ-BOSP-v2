import test from "node:test";
import assert from "node:assert/strict";
import {
  appendMissingDraftRkasBaseItems,
  buildDraftRkasExcelRows,
  draftRkasArkasName,
  draftRkasBkuIdentityMatches,
  draftRkasSourceIdentity,
  draftRkasIdentityForMatching,
  draftRkasSyncIdentityMatches,
  findDraftRkasReferenceForBaseItem,
  draftRkasDuplicateMatches,
  draftRkasSearchText,
  filterActiveDraftRkasItems,
  filterDraftRkasReferencesForContext,
  draftRkasSourceItemKey,
  findDraftRkasBaseItemBySourceId,
  hasDraftRkasPriceChange,
  hasDraftRkasDuplicate,
  insertMissingDraftRkasBaseItems,
  replaceDraftRkasReferenceScope,
  reconcileDeletedDraftRkasItemsAfterSync,
  selectActiveDraftRowForBase,
  sortDraftRkasBarangReferences,
} from "../src/rkasDraftItems.mjs";

test("replaces references only in the selected year and fund scope", () => {
  const otherScope = {
    fiscal_year: 2026,
    source_fund_id: "fund-1",
    id_barang: "old-year",
  };
  const staleReference = {
    fiscal_year: 2027,
    source_fund_id: "fund-1",
    id_barang: "stale",
  };
  const refreshedReference = {
    fiscal_year: 2027,
    source_fund_id: "fund-1",
    id_barang: "current",
  };

  assert.deepEqual(
    replaceDraftRkasReferenceScope(
      [otherScope, staleReference],
      [refreshedReference],
      { fiscal_year: 2027, source_fund_id: "fund-1" },
    ),
    [otherScope, refreshedReference],
  );
  assert.deepEqual(
    replaceDraftRkasReferenceScope(
      [otherScope, staleReference],
      [],
      { fiscal_year: 2027, source_fund_id: "fund-1" },
    ),
    [otherScope],
  );
});

test("filters Draft RKAS references to the selected year and fund", () => {
  const activeReference = {
    fiscal_year: 2027,
    source_fund_id: "fund-1",
    id_barang: "active",
  };
  const references = [
    activeReference,
    { fiscal_year: 2026, source_fund_id: "fund-1", id_barang: "old-year" },
    { fiscal_year: 2027, source_fund_id: "fund-2", id_barang: "other-fund" },
  ];

  assert.deepEqual(
    filterDraftRkasReferencesForContext(references, {
      fiscal_year: 2027,
      source_fund_id: "fund-1",
      budget_id: "budget-1",
    }),
    [activeReference],
  );
  assert.deepEqual(filterDraftRkasReferencesForContext(references, null), []);
});

test("prefers the item reference from the active RKAS year and fund", () => {
  const oldReference = {
    fiscal_year: 2026,
    source_fund_id: "fund-1",
    id_barang: "barang-1",
    kode_rekening: "5.1.02.01",
    nama_barang: "Nama lama",
  };
  const activeReference = {
    fiscal_year: 2027,
    source_fund_id: "fund-1",
    id_barang: "barang-1",
    kode_rekening: "5.1.02.01",
    nama_barang: "Nama ARKAS terbaru",
  };
  const references = [oldReference, activeReference];
  const context = { fiscal_year: 2027, source_fund_id: "fund-1" };

  assert.equal(
    findDraftRkasReferenceForBaseItem(
      { id_barang: "barang-1", account_code: "5.1.02.01" },
      references,
      context,
    ),
    activeReference,
  );
  assert.deepEqual(
    sortDraftRkasBarangReferences(references, context),
    [activeReference, oldReference],
  );
  assert.equal(
    findDraftRkasReferenceForBaseItem(
      { id_barang: "barang-1", account_code: "5.1.02.01" },
      [oldReference],
      context,
    ),
    null,
  );
});

test("uses the ARKAS source name when an item reference name is missing", () => {
  assert.equal(
    draftRkasArkasName({
      nama_barang: "",
      _base_item: { source_description: "Nama dari ARKAS" },
    }),
    "Nama dari ARKAS",
  );
  assert.equal(
    draftRkasArkasName({
      nama_barang: "Nama Referensi",
      _base_item: { source_description: "Nama dari ARKAS" },
    }),
    "Nama dari ARKAS",
  );
  assert.equal(
    draftRkasArkasName({
      nama_barang: "Nama Referensi",
      _base_item: { source_description: "" },
    }),
    "Nama Referensi",
  );
  assert.equal(
    draftRkasArkasName({
      nama_barang: "  ",
      _base_item: { source_description: "Nama dari ARKAS" },
    }),
    "Nama dari ARKAS",
  );
});

test("searches Draft RKAS by the displayed ARKAS source description", () => {
  const searchText = draftRkasSearchText({
    nama_barang: "",
    _base_item: { source_description: "Biaya Pendaftaran Google Developer" },
  });

  assert.ok(searchText.includes("developer"));
});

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
  assert.equal(rows[0]["Volume Mar"], null);
  assert.equal(rows[0]["Volume Des"], null);
  assert.equal(rows[0]["Harga Satuan"], 12500);
  assert.equal(rows[0]["Harga"], 37500);
});

test("exports a Draft total that includes BKU actual price and planned remainder", () => {
  const [row] = buildDraftRkasExcelRows(
    [
      {
        source_item_id: "rkas-item-1",
        unit_price: 100,
        monthly_volumes: [5, ...Array(11).fill(0)],
        _base_item: {
          bku_realization_monthly_volumes: [3, ...Array(11).fill(0)],
          bku_realization_monthly_amounts: [240, ...Array(11).fill(0)],
        },
      },
    ],
    () => false,
  );

  assert.equal(row.Harga, 440);
});

test("uses the ARKAS source description when no item reference is available", () => {
  const rows = buildDraftRkasExcelRows(
    [
      {
        source_item_id: "rkas-item-1",
        activity_name: "Kegiatan Uji",
        monthly_volumes: [1, ...Array(11).fill(0)],
        unit_price: 5000,
        _base_item: { source_description: "Nama dari ARKAS" },
      },
      {
        monthly_volumes: Array(12).fill(0),
        unit_price: 0,
      },
    ],
    () => false,
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0]["Nama Barang/Jasa sesuai ARKAS"], "Nama dari ARKAS");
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

test("duplicate identity ignores custom text and uses all source identity fields", () => {
  const item = {
    activity_name: "Kegiatan",
    explanation: "Penjelasan awal",
    kode_rekening: "R1",
    id_barang: "barang-1",
    nama_barang: "Barang",
    satuan: "paket",
    unit_price: 100,
  };

  assert.equal(
    draftRkasDuplicateMatches(item, {
      ...item,
      explanation: "Penjelasan berbeda",
      nama_barang_custom: "Nama pilihan pengguna",
    }),
    true,
  );
  assert.equal(
    draftRkasDuplicateMatches(item, { ...item, has_bku_realization: true }),
    false,
  );
  assert.equal(
    draftRkasDuplicateMatches(item, { ...item, has_bku_remainder: true }),
    false,
  );
  assert.equal(
    draftRkasDuplicateMatches(item, {
      ...item,
      kode_rekening: "R2",
    }),
    false,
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
  const baseItems = [
    {
      item_id: "rkas-1",
      activity_name: "Kegiatan A",
      account_code: "5.1.02.01",
      id_barang: "barang-1",
      description: "Barang A",
      unit: "paket",
      unit_price: 100,
    },
    {
      item_id: "rkas-2",
      activity_name: "Kegiatan B",
      account_code: "5.1.02.02",
      id_barang: "barang-2",
      description: "Barang B",
      unit: "unit",
      unit_price: 250,
    },
  ];

  assert.equal(
    findDraftRkasBaseItemBySourceId(
      {
        source_item_id: "rkas-2",
        source_snapshot: draftRkasSourceIdentity(baseItems[1]),
      },
      baseItems,
      draftRkasSourceIdentity,
    ),
    baseItems[1],
  );
  assert.equal(
    findDraftRkasBaseItemBySourceId(
      {
        source_item_id: "rkas-2",
        source_snapshot: draftRkasSourceIdentity(baseItems[1]),
      },
      [
        {
          ...baseItems[1],
          account_code: "5.1.02.09",
        },
      ],
      draftRkasSourceIdentity,
    ),
    null,
  );
  assert.equal(
    findDraftRkasBaseItemBySourceId(
      {
        source_item_id: "missing",
        source_snapshot: draftRkasSourceIdentity(baseItems[1]),
      },
      baseItems,
      draftRkasSourceIdentity,
    ),
    null,
  );
  assert.equal(
    findDraftRkasBaseItemBySourceId({}, baseItems, draftRkasSourceIdentity),
    null,
  );
});

test("sync identity requires every field and item name or ID", () => {
  const identity = {
    activity_name: "Kegiatan A",
    account_code: "5.1.02.01",
    id_barang: "barang-1",
    item_name: "Barang A",
    unit: "paket",
    unit_price: 100,
  };

  assert.equal(draftRkasSyncIdentityMatches(identity, { ...identity }), true);
  assert.equal(
    draftRkasSyncIdentityMatches(identity, {
      ...identity,
      nama_barang_custom: "Nama pilihan pengguna",
      explanation: "Penjelasan pilihan pengguna",
    }),
    true,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(
      {
        ...identity,
        id_barang: "barang-lama",
        item_name: "",
        display_item_name: "",
      },
      {
        ...identity,
        id_barang: "barang-baru",
        item_name: "",
        display_item_name: "",
        nama_barang_custom: "Nama pilihan pengguna",
      },
    ),
    false,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(
      { ...identity, monthly_volumes: [1, ...Array(11).fill(0)] },
      { ...identity, monthly_volumes: [2, ...Array(11).fill(0)] },
    ),
    true,
  );
  for (const changed of [
    { activity_name: "Kegiatan B" },
    { account_code: "5.1.02.02" },
    { unit: "unit" },
    { unit_price: 101 },
    { id_barang: "barang-2", item_name: "Barang B" },
  ]) {
    assert.equal(
      draftRkasSyncIdentityMatches(identity, { ...identity, ...changed }),
      false,
    );
  }
  assert.equal(
    draftRkasSyncIdentityMatches(identity, {
      ...identity,
      item_name: "Nama Baru",
    }),
    true,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(identity, {
      ...identity,
      id_barang: "barang-lain",
    }),
    true,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(
      {
        ...identity,
        id_barang: "barang-lama",
        item_name: "Nama lama",
        display_item_name: "Barang A",
      },
      {
        ...identity,
        id_barang: "barang-baru",
        item_name: "Nama sumber lain",
        display_item_name: "Barang A",
      },
    ),
    true,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(
      { ...identity, id_barang: "", item_name: "", display_item_name: "Barang A" },
      {
        ...identity,
        id_barang: "",
        item_name: "",
        display_item_name: "Barang A",
        nama_barang_custom: "Nama custom pengguna",
        explanation: "Penjelasan pengguna",
      },
    ),
    true,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(identity, { ...identity, unit_price: null }),
    false,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(identity, { ...identity, unit: "" }),
    false,
  );
});

test("BKU identity requires four fields and ignores unit price", () => {
  const identity = {
    activity_name: "Kegiatan A",
    account_code: "5.1.02.01",
    id_barang: "barang-1",
    item_name: "Barang A",
    unit: "paket",
    unit_price: 100,
  };

  assert.equal(
    draftRkasBkuIdentityMatches(identity, {
      ...identity,
      unit_price: 150,
      nama_barang_custom: "Nama pilihan pengguna",
      explanation: "Penjelasan pilihan pengguna",
    }),
    true,
  );
  assert.equal(
    draftRkasBkuIdentityMatches(
      { ...identity, id_barang: "barang-lama", item_name: "" },
      {
        ...identity,
        id_barang: "barang-baru",
        item_name: "",
        nama_barang_custom: "Nama pilihan pengguna",
      },
    ),
    false,
  );
  for (const changed of [
    { activity_name: "Kegiatan B" },
    { account_code: "5.1.02.02" },
    { unit: "unit" },
    { id_barang: "barang-2", item_name: "Barang B" },
  ]) {
    assert.equal(
      draftRkasBkuIdentityMatches(identity, { ...identity, ...changed }),
      false,
    );
  }
  assert.equal(
    draftRkasBkuIdentityMatches(
      { ...identity, id_barang: "" },
      { ...identity, id_barang: "" },
    ),
    true,
  );
});

test("detects a Draft unit price that differs from its RKAS source", () => {
  assert.equal(hasDraftRkasPriceChange(12500, 10000), true);
  assert.equal(hasDraftRkasPriceChange(10000, 10000), false);
  assert.equal(hasDraftRkasPriceChange(null, 0), false);
  assert.equal(hasDraftRkasPriceChange(12000, 12000), false);
});

test("regenerates a deleted Draft row matched by its current source identity", () => {
  const oldSnapshot = {
    activity_name: "Kegiatan",
    account_code: "R1",
    id_barang: "barang-1",
    item_name: "Barang",
    unit: "paket",
    unit_price: 100,
  };
  const deletedItem = {
    is_removed: true,
    source_snapshot: oldSnapshot,
    activity_name: "Kegiatan",
    kode_rekening: "R1",
    id_barang: "barang-1",
    nama_barang: "Barang",
    satuan: "paket",
    unit_price: 120,
    monthly_volumes: Array(12).fill(0),
  };
  const sourceItem = {
    item_id: "rkas-item-1",
    activity_name: "Kegiatan",
    account_code: "R1",
    id_barang: "barang-1",
    source_description: "Barang",
    unit: "paket",
    unit_price: 120,
  };
  const sourceIdentity = draftRkasSourceIdentity(sourceItem);
  const base = { ...sourceItem, monthly_volumes: [4, ...Array(11).fill(0)] };

  assert.equal(
    draftRkasSyncIdentityMatches(
      draftRkasIdentityForMatching(deletedItem),
      sourceIdentity,
    ),
    true,
  );
  assert.equal(
    draftRkasSyncIdentityMatches(oldSnapshot, sourceIdentity),
    false,
  );

  const reconciled = reconcileDeletedDraftRkasItemsAfterSync(
    [deletedItem],
    (item) =>
      draftRkasSyncIdentityMatches(
        draftRkasIdentityForMatching(item),
        sourceIdentity,
      )
        ? base
        : null,
  );
  const merged = appendMissingDraftRkasBaseItems(
    reconciled.items,
    [base],
    (item) =>
      item.source_item_id === "rkas-item-1" ? base : null,
    (missingItems) =>
      missingItems.map((item) => ({
        source_item_id: item.item_id,
        monthly_volumes: [...item.monthly_volumes],
        unit_price: item.unit_price,
        is_removed: false,
      })),
  );
  assert.equal(reconciled.removedCount, 1);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.items[0].source_item_id, "rkas-item-1");
  assert.equal(merged.items[0].is_removed, false);
  assert.deepEqual(merged.items[0].monthly_volumes, base.monthly_volumes);
});

test("regenerates a source row when its deleted Draft marker is incomplete", () => {
  const base = {
    item_id: "rkas-item-1",
    monthly_volumes: [3, ...Array(11).fill(0)],
    has_bku_realization: false,
    has_bku_remainder: false,
  };
  const incompleteDeletedItem = {
    is_removed: true,
    monthly_volumes: [1, ...Array(11).fill(0)],
  };
  const reconciled = reconcileDeletedDraftRkasItemsAfterSync(
    [incompleteDeletedItem],
    () => null,
  );
  const merged = appendMissingDraftRkasBaseItems(
    reconciled.items,
    [base],
    () => null,
    (missingItems) =>
      missingItems.map((item) => ({
        source_item_id: item.item_id,
        monthly_volumes: [...item.monthly_volumes],
        is_removed: false,
      })),
  );

  assert.equal(reconciled.removedCount, 1);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.items[0].source_item_id, "rkas-item-1");
  assert.equal(merged.items[0].is_removed, false);
  assert.deepEqual(merged.items[0].monthly_volumes, base.monthly_volumes);
});

test("removed RKAS rows do not block an active duplicate", () => {
  const candidate = {
    master_barang_arkas_id: 1,
    activity_name: "Kegiatan",
    kode_rekening: "R1",
    id_barang: "barang-1",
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
  assert.equal(
    hasDraftRkasDuplicate(
      [candidate],
      { ...candidate, nama_barang_custom: "Nama pilihan pengguna" },
      isRemoved,
    ),
    true,
  );
});

test("filters deleted Draft rows from active items", () => {
  const active = { name: "Aktif" };
  const deleted = { name: "Dihapus", is_removed: true };

  assert.deepEqual(
    filterActiveDraftRkasItems(
      [active, deleted],
      (item) => item.is_removed,
    ),
    [active],
  );
});

test("regenerates deleted rows after sync without duplicating them on later sync", () => {
  const base = {
    item_id: "rkas-item-1",
    monthly_volumes: [4, ...Array(11).fill(0)],
    unit_price: 100,
    has_bku_realization: false,
    has_bku_remainder: false,
  };
  const deletedItem = {
    source_item_id: "rkas-item-1",
    is_removed: true,
    explanation: "Penjelasan Draft",
    unit_price: 150,
    monthly_volumes: [1, ...Array(11).fill(0)],
  };
  const findBaseItem = (item) =>
    item.source_item_id === base.item_id ? base : null;
  const createDraftItems = (items) =>
    items.map((item) => ({
      source_item_id: item.item_id,
      monthly_volumes: [...item.monthly_volumes],
      unit_price: item.unit_price,
      is_removed: false,
    }));

  const reconciled = reconcileDeletedDraftRkasItemsAfterSync(
    [deletedItem],
    findBaseItem,
  );
  const merged = appendMissingDraftRkasBaseItems(
    reconciled.items,
    [base],
    findBaseItem,
    createDraftItems,
  );
  assert.equal(reconciled.removedCount, 1);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.items[0].is_removed, false);
  assert.equal(merged.items[0].unit_price, base.unit_price);
  assert.deepEqual(merged.items[0].monthly_volumes, base.monthly_volumes);

  const nextSync = reconcileDeletedDraftRkasItemsAfterSync(
    merged.items,
    findBaseItem,
  );
  const nextMerge = appendMissingDraftRkasBaseItems(
    nextSync.items,
    [base],
    findBaseItem,
    createDraftItems,
  );
  assert.equal(nextMerge.addedCount, 0);
  assert.equal(nextMerge.items.length, 1);
  assert.equal(nextMerge.items[0].is_removed, false);
});

test("regenerates one Draft row per RKAS source after sync", () => {
  const bases = {
    first: {
      item_id: "first",
      monthly_volumes: [4, ...Array(11).fill(0)],
      has_bku_realization: false,
      has_bku_remainder: false,
    },
    second: {
      item_id: "second",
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
  const merged = appendMissingDraftRkasBaseItems(
    result.items,
    Object.values(bases),
    (item) => bases[item.source],
    (missingItems) =>
      missingItems.map((item) => ({
        source: item.item_id,
        monthly_volumes: [...item.monthly_volumes],
        is_removed: false,
      })),
  );

  assert.equal(result.removedCount, 4);
  assert.equal(merged.addedCount, 2);
  assert.equal(merged.items.length, 2);
  assert.ok(merged.items.every((item) => !item.is_removed));
  assert.deepEqual(
    merged.items.map((item) => item.source).sort(),
    ["first", "second"],
  );
});

test("keeps an existing active row instead of preserving its deleted duplicate", () => {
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

  assert.equal(result.removedCount, 1);
  assert.deepEqual(result.items, [activeRow]);
});

test("removes duplicate active rows for the same source after sync", () => {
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

  assert.equal(result.removedCount, 1);
  assert.deepEqual(result.items, [activeRows[0]]);
});

test("regenerates a removed BKU source row with its current source volume", () => {
  const base = {
    item_id: "rkas-item-1",
    monthly_volumes: [4, ...Array(11).fill(0)],
    has_bku_realization: true,
    has_bku_remainder: true,
  };

  const result = reconcileDeletedDraftRkasItemsAfterSync(
    [{
      source_item_id: "rkas-item-1",
      is_removed: true,
      monthly_volumes: Array(12).fill(0),
    }],
    (item) => item.source_item_id === base.item_id ? base : null,
  );
  const merged = appendMissingDraftRkasBaseItems(
    result.items,
    [base],
    (item) => item.source_item_id === base.item_id ? base : null,
    (missingItems) =>
      missingItems.map((item) => ({
        source_item_id: item.item_id,
        monthly_volumes: [...item.monthly_volumes],
        is_removed: false,
        has_bku_realization: item.has_bku_realization,
        has_bku_remainder: item.has_bku_remainder,
      })),
  );

  assert.equal(result.removedCount, 1);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.items[0].is_removed, false);
  assert.equal(merged.items[0].has_bku_realization, true);
  assert.deepEqual(merged.items[0].monthly_volumes, base.monthly_volumes);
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

  assert.equal(result.removedCount, 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].is_removed, false);
});

test("ignores removed draft rows when building planned base items so sync restores original volumes", () => {
  const sourceBase = {
    item_id: "item-removed-restore",
    unit_price: 50000,
    monthly_volumes: [2, 0, 3, ...Array(9).fill(0)],
  };
  const savedDraftRows = [
    {
      source_item_id: "item-removed-restore",
      unit_price: 50000,
      monthly_volumes: Array(12).fill(0),
      is_removed: true,
    },
  ];

  const { matchingRows, savedRow } = selectActiveDraftRowForBase(
    sourceBase,
    savedDraftRows,
  );
  assert.equal(matchingRows.length, 0);
  assert.equal(savedRow, undefined);

  const plannedBase = savedRow
    ? { ...sourceBase, monthly_volumes: savedRow.monthly_volumes }
    : sourceBase;
  const reconciled = reconcileDeletedDraftRkasItemsAfterSync(
    savedDraftRows,
    (item) => (item.source_item_id === plannedBase.item_id ? plannedBase : null),
  );
  const merged = appendMissingDraftRkasBaseItems(
    reconciled.items,
    [plannedBase],
    (item) => (item.source_item_id === plannedBase.item_id ? plannedBase : null),
    (missingItems) =>
      missingItems.map((base) => ({
        source_item_id: base.item_id,
        unit_price: base.unit_price,
        monthly_volumes: [...base.monthly_volumes],
        is_removed: false,
      })),
  );

  assert.equal(reconciled.removedCount, 1);
  assert.equal(merged.addedCount, 1);
  assert.deepEqual(merged.items[0].monthly_volumes, [2, 0, 3, ...Array(9).fill(0)]);
});

test("selectActiveDraftRowForBase prefers active row over removed row", () => {
  const sourceBase = {
    item_id: "item-mixed",
    unit_price: 25000,
    monthly_volumes: [4, ...Array(11).fill(0)],
  };
  const removedRow = {
    source_item_id: "item-mixed",
    unit_price: 25000,
    monthly_volumes: Array(12).fill(0),
    is_removed: true,
  };
  const activeRow = {
    source_item_id: "item-mixed",
    unit_price: 25000,
    monthly_volumes: [2, ...Array(11).fill(0)],
    is_removed: false,
  };

  const { matchingRows, savedRow } = selectActiveDraftRowForBase(sourceBase, [
    removedRow,
    activeRow,
  ]);
  assert.equal(matchingRows.length, 1);
  assert.equal(savedRow, activeRow);
});

test("selectActiveDraftRowForBase ignores zero-volume rows when ignoreZeroVolume is enabled", () => {
  const sourceBase = {
    item_id: "item-zero-corrupt",
    unit_price: 83100,
    monthly_volumes: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
  };
  const zeroRow = {
    source_item_id: "item-zero-corrupt",
    unit_price: 83100,
    monthly_volumes: Array(12).fill(0),
    is_removed: false,
  };

  const ignored = selectActiveDraftRowForBase(sourceBase, [zeroRow], undefined, {
    ignoreZeroVolume: true,
  });
  assert.equal(ignored.matchingRows.length, 0);
  assert.equal(ignored.savedRow, undefined);

  const keptWithoutOption = selectActiveDraftRowForBase(sourceBase, [zeroRow]);
  assert.equal(keptWithoutOption.matchingRows.length, 1);
  assert.equal(keptWithoutOption.savedRow, zeroRow);
});

test("insertMissingDraftRkasBaseItems restores 83100 between 82300 and 84700 in the same group", () => {
  const b81500 = { item_id: "id-81500", activity_name: "Pengadaan Buku", account_code: "5.2.05.01.01.0001", unit_price: 81500, monthly_volumes: [0,0,0,0,0,0,1,0,0,0,0,0] };
  const b82300 = { item_id: "id-82300", activity_name: "Pengadaan Buku", account_code: "5.2.05.01.01.0001", unit_price: 82300, monthly_volumes: [0,0,0,0,0,0,2,0,0,0,0,0] };
  const b83100 = { item_id: "id-83100", activity_name: "Pengadaan Buku", account_code: "5.2.05.01.01.0001", unit_price: 83100, monthly_volumes: [0,0,0,0,0,0,1,0,0,0,0,0] };
  const b84700 = { item_id: "id-84700", activity_name: "Pengadaan Buku", account_code: "5.2.05.01.01.0001", unit_price: 84700, monthly_volumes: [0,0,0,0,0,0,1,0,0,0,0,0] };
  const bOther = { item_id: "id-other", activity_name: "Kegiatan Lain", account_code: "5.1.02", unit_price: 50000, monthly_volumes: [1,0,0,0,0,0,0,0,0,0,0,0] };

  const baseItems = [b81500, b82300, b83100, b84700, bOther];
  const draftItems = [
    { source_item_id: "id-81500", activity_name: "Pengadaan Buku", kode_rekening: "5.2.05.01.01.0001", unit_price: 81500 },
    { source_item_id: "id-82300", activity_name: "Pengadaan Buku", kode_rekening: "5.2.05.01.01.0001", unit_price: 82300 },
    { source_item_id: "id-84700", activity_name: "Pengadaan Buku", kode_rekening: "5.2.05.01.01.0001", unit_price: 84700 },
    { source_item_id: "id-other", activity_name: "Kegiatan Lain", kode_rekening: "5.1.02", unit_price: 50000 },
  ];

  const merged = insertMissingDraftRkasBaseItems(
    draftItems,
    baseItems,
    (item) => baseItems.find((b) => b.item_id === item.source_item_id) || null,
    (missing) =>
      missing.map((b) => ({
        source_item_id: b.item_id,
        activity_name: b.activity_name,
        kode_rekening: b.account_code,
        unit_price: b.unit_price,
        monthly_volumes: [...b.monthly_volumes],
      })),
  );

  assert.equal(merged.addedCount, 1);
  assert.deepEqual(
    merged.items.map((item) => item.unit_price),
    [81500, 82300, 83100, 84700, 50000],
  );
});
