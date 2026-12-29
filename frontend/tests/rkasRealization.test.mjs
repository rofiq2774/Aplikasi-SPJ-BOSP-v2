import test from "node:test";
import assert from "node:assert/strict";
import {
  applyBkuRealizationsToRkasItems,
  calculateRkasDraftLineAmount,
  calculateRkasDraftMonthAmount,
  enrichBkuActivityNames,
} from "../src/rkasRealization.mjs";
import { calculateRkasPaguBalance } from "../src/rkasSavings.mjs";

const budgetItem = {
  item_id: "rapbs-active",
  id_barang: "item-1",
  activity_name: "Kegiatan A",
  activity_code: "K1",
  account_code: "R1",
  description: "Barang",
  source_description: "Barang",
  unit: "unit",
  monthly_volumes: [0, 0, 11, ...Array(9).fill(0)],
  monthly_amounts: [0, 0, 1100, ...Array(9).fill(0)],
  unit_price: 100,
};

function bkuTransaction(overrides = {}) {
  return {
    no_bukti: "BPU-001",
    fiscal_year: 2026,
    source_fund_id: "fund-1",
    budget_id: "budget-active",
    arkas_item_id: "rapbs-active",
    nama_kegiatan: "Kegiatan A",
    id_barang: "item-1",
    nama_barang: "Barang",
    kode_kegiatan: "K1",
    kode_rekening: "R1",
    satuan: "unit",
    tanggal: "15-03-2026",
    volume: 5,
    harga_satuan: 100,
    pengeluaran: 500,
    ...overrides,
  };
}

function calculate(baseItems, transactions) {
  return applyBkuRealizationsToRkasItems(baseItems, transactions, {
    fiscalYear: 2026,
    sourceFundId: "fund-1",
    budgetId: "budget-active",
  });
}

test("keeps one budget parent and stores different-price transactions as details", () => {
  const [item] = calculate(
    [budgetItem],
    [
      bkuTransaction(),
      bkuTransaction({
        no_bukti: "BPU-002",
        tanggal: "15-04-2026",
        volume: 3,
        harga_satuan: 120,
        pengeluaran: 360,
      }),
    ],
  );

  assert.equal(calculate([budgetItem], [bkuTransaction()]).length, 1);
  assert.deepEqual(item.monthly_volumes, [0, 0, 11, ...Array(9).fill(0)]);
  assert.deepEqual(item.bku_realization_monthly_volumes, [0, 0, 8, ...Array(9).fill(0)]);
  assert.deepEqual(item.bku_remainder_monthly_volumes, [0, 0, 3, ...Array(9).fill(0)]);
  assert.equal(item.monthly_amounts[2], 1160);
  assert.equal(item.annual_amount, 1160);
  assert.equal(item.has_bku_realization, true);
  assert.equal(item.has_bku_remainder, true);
  assert.deepEqual(
    item.bku_realization_details.map(({ tanggal, unit_price, amount }) => ({
      tanggal,
      unit_price,
      amount,
    })),
    [
      { tanggal: "15-03-2026", unit_price: 100, amount: 500 },
      { tanggal: "15-04-2026", unit_price: 120, amount: 360 },
    ],
  );
  assert.deepEqual(item.bku_realization_details[1].allocations, [
    { budget_month: 3, volume: 3, amount: 360, over_volume: false },
  ]);
});

test("groups same-price transactions in one parent without moving transaction dates", () => {
  const [item] = calculate(
    [budgetItem],
    [
      bkuTransaction(),
      bkuTransaction({
        no_bukti: "BPU-002",
        tanggal: "15-04-2026",
        volume: 3,
        pengeluaran: 300,
      }),
    ],
  );

  assert.equal(item.bku_realization_details.length, 2);
  assert.equal(item.bku_realization_monthly_volumes[2], 8);
  assert.equal(item.monthly_amounts[2], 1100);
  assert.deepEqual(
    item.bku_realization_details.map((detail) => detail.transaction_month),
    [3, 4],
  );
});

test("counts a lower BKU price once through the remaining planned volume", () => {
  const [item] = calculate(
    [budgetItem],
    [
      bkuTransaction({
        volume: 5,
        harga_satuan: 80,
        pengeluaran: 400,
      }),
    ],
  );
  const draftTotal = item.annual_amount;

  assert.equal(draftTotal, 1000);
  assert.equal(
    calculateRkasPaguBalance(1100, draftTotal).remaining,
    100,
  );
});

test("calculates Draft month and line amounts from BKU prices only once", () => {
  const [base] = calculate(
    [budgetItem],
    [
      bkuTransaction({
        volume: 5,
        harga_satuan: 80,
        pengeluaran: 400,
      }),
    ],
  );
  const draftRow = {
    unit_price: 100,
    monthly_volumes: [...base.monthly_volumes],
    _base_item: base,
  };

  assert.equal(calculateRkasDraftMonthAmount(draftRow, 2), 1000);
  assert.equal(calculateRkasDraftLineAmount(draftRow), 1000);
});

test("allocates a later transaction to the prior planned month and leaves its date intact", () => {
  const [item] = calculate(
    [budgetItem],
    [
      bkuTransaction({
        tanggal: "15-04-2026",
        volume: 3,
        pengeluaran: 300,
      }),
    ],
  );

  assert.deepEqual(item.monthly_volumes, [0, 0, 11, ...Array(9).fill(0)]);
  assert.equal(item.bku_realization_monthly_volumes[2], 3);
  assert.equal(item.bku_realization_details[0].transaction_month, 4);
  assert.equal(item.bku_realization_details[0].allocations[0].budget_month, 3);
});

test("does not map a realization before the first budgeted month", () => {
  const [item] = calculate(
    [budgetItem],
    [bkuTransaction({ tanggal: "15-02-2026", volume: 8, pengeluaran: 800 })],
  );

  assert.deepEqual(item.monthly_volumes, budgetItem.monthly_volumes);
  assert.equal(item.has_bku_realization, false);
});

test("matches the referenced RKAS row before considering descriptive identity", () => {
  const [item] = calculate(
    [budgetItem],
    [
      bkuTransaction({
        nama_kegiatan: "Kegiatan berbeda",
        kode_rekening: "R2",
        id_barang: "barang-lain",
        nama_barang: "Barang lain",
        satuan: "paket",
        volume: 2,
        pengeluaran: 200,
      }),
    ],
  );

  assert.equal(item.has_bku_realization, true);
  assert.equal(item.bku_realization_monthly_volumes[2], 2);
});

test("does not fall back when a supplied source row ID is unknown", () => {
  const [item] = calculate(
    [budgetItem],
    [
      bkuTransaction({
        arkas_item_id: "rapbs-old",
        volume: 2,
        pengeluaran: 200,
      }),
    ],
  );

  assert.equal(item.has_bku_realization, false);
});

test("fallback requires all four BKU identity fields", () => {
  for (const changed of [
    { nama_kegiatan: "Kegiatan B" },
    { kode_rekening: "R2" },
    { id_barang: "item-2", nama_barang: "Barang B" },
    { satuan: "paket" },
  ]) {
    const [item] = calculate(
      [budgetItem],
      [
        bkuTransaction({
          arkas_item_id: "",
          ...changed,
          volume: 2,
          pengeluaran: 200,
        }),
      ],
    );

    assert.equal(item.has_bku_realization, false);
  }
});

test("fallback uses the source name when a catalog ID is missing", () => {
  const sourceItem = {
    ...budgetItem,
    id_barang: "",
    description: "",
    source_description: "Barang",
  };
  const [item] = calculate(
    [sourceItem],
    [
      bkuTransaction({
        arkas_item_id: "",
        id_barang: "",
        nama_barang: "",
        uraian: "Barang",
        volume: 3,
        harga_satuan: 150,
        pengeluaran: 450,
      }),
    ],
  );

  assert.equal(item.has_bku_realization, true);
  assert.equal(item.bku_realization_details[0].unit_price, 150);
});

test("fallback prefers the remaining budget row with the matching planned price", () => {
  const higherPriced = {
    ...budgetItem,
    item_id: "rapbs-high",
    monthly_volumes: [0, 0, 5, ...Array(9).fill(0)],
    unit_price: 100,
  };
  const matchingPrice = {
    ...budgetItem,
    item_id: "rapbs-matching",
    monthly_volumes: [0, 0, 3, ...Array(9).fill(0)],
    unit_price: 90,
  };
  const mapped = calculate(
    [higherPriced, matchingPrice],
    [
      bkuTransaction({
        arkas_item_id: "",
        volume: 2,
        harga_satuan: 90,
        pengeluaran: 180,
      }),
    ],
  );

  assert.equal(mapped[0].has_bku_realization, false);
  assert.equal(mapped[1].has_bku_realization, true);
  assert.equal(mapped[1].bku_realization_monthly_volumes[2], 2);
});

test("flags over-volume without treating the item as unrealized", () => {
  const smallBudget = {
    ...budgetItem,
    monthly_volumes: [0, 0, 2, ...Array(9).fill(0)],
  };
  const [item] = calculate(
    [smallBudget],
    [bkuTransaction({ volume: 3, pengeluaran: 300 })],
  );

  assert.deepEqual(item.monthly_volumes, [0, 0, 3, ...Array(9).fill(0)]);
  assert.equal(item.has_bku_realization, true);
  assert.equal(item.has_bku_remainder, false);
  assert.deepEqual(item.bku_over_volume_months, [3]);
  assert.equal(item.bku_realization_details[0].allocations[1].over_volume, true);
});

test("excludes receipts and zero-spend BKU records", () => {
  const mapped = calculate(
    [budgetItem],
    [
      bkuTransaction({
        penerimaan: 500,
        pengeluaran: 0,
      }),
      bkuTransaction({
        no_bukti: "BPU-002",
        pengeluaran: 0,
      }),
    ],
  );

  assert.equal(mapped[0].has_bku_realization, false);
});

test("uses a supplied planned month when allocating a referenced transaction", () => {
  const [item] = calculate(
    [budgetItem],
    [
      bkuTransaction({
        tanggal: "15-04-2026",
        rkas_month: 3,
        volume: 3,
        pengeluaran: 300,
      }),
    ],
  );

  assert.equal(item.bku_realization_details[0].allocations[0].budget_month, 3);
});

test("resolves stored BKU activity names before applying fallback matching", () => {
  const transactions = enrichBkuActivityNames(
    [
      bkuTransaction({
        arkas_item_id: "",
        nama_kegiatan: "",
      }),
    ],
    [{ kode_kegiatan: "K1", nama_kegiatan: "Kegiatan A" }],
  );
  const [item] = calculate([budgetItem], transactions);

  assert.equal(item.has_bku_realization, true);
});

test("maps BNU spending transactions as BKU realizations", () => {
  const [item] = calculate(
    [budgetItem],
    [bkuTransaction({ no_bukti: "BNU01", volume: 2, pengeluaran: 200 })],
  );

  assert.equal(item.has_bku_realization, true);
});

test("keeps all lines from the newest BKU revision without false remainder", () => {
  const julyBudgetItem = {
    ...budgetItem,
    monthly_volumes: Array.from({ length: 12 }, (_, index) =>
      index === 6 ? 63 : 0,
    ),
  };
  const [item] = calculate(
    [julyBudgetItem],
    [
      bkuTransaction({
        budget_id: "budget-old",
        tanggal: "15-08-2026",
        volume: 50,
        pengeluaran: 5000,
        source_updated_at: "2026-03-10T10:00:00",
      }),
      bkuTransaction({
        budget_id: "budget-active",
        tanggal: "15-08-2026",
        volume: 54,
        harga_satuan: 125,
        pengeluaran: 6750,
        source_updated_at: "2026-03-10T11:00:00",
      }),
      bkuTransaction({
        budget_id: "budget-active",
        no_bukti: "BPU-002",
        tanggal: "15-08-2026",
        volume: 9,
        harga_satuan: 125,
        pengeluaran: 1125,
        source_updated_at: "2026-03-10T11:00:00",
      }),
    ],
  );

  assert.equal(item.has_bku_remainder, false);
  assert.equal(item.has_bku_realization, true);
  assert.deepEqual(
    item.monthly_volumes,
    [0, 0, 0, 0, 0, 0, 63, 0, 0, 0, 0, 0],
  );
  assert.equal(item.monthly_amounts[6], 7875);
  assert.equal(item.bku_realization_details.length, 2);
});

test("ignores BKU from another fiscal scope", () => {
  const [item] = calculate(
    [budgetItem],
    [bkuTransaction({ source_fund_id: "fund-2" })],
  );

  assert.deepEqual(item.monthly_volumes, budgetItem.monthly_volumes);
  assert.equal(item.has_bku_realization, false);
});
