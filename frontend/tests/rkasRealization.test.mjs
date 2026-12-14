import test from "node:test";
import assert from "node:assert/strict";
import { applyBkuRealizationsToRkasItems } from "../src/rkasRealization.mjs";

const budgetItem = {
  item_id: "rapbs-active",
  id_barang: "item-1",
  activity_code: "K1",
  account_code: "R1",
  description: "Barang",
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
    id_barang: "item-1",
    kode_kegiatan: "K1",
    kode_rekening: "R1",
    tanggal: "15-03-2026",
    volume: 5,
    harga_satuan: 100,
    pengeluaran: 500,
    ...overrides,
  };
}

test("creates separate rows for different realized prices and maps their months", () => {
  const mapped = applyBkuRealizationsToRkasItems(
    [budgetItem],
    [
      bkuTransaction(),
      bkuTransaction({
        no_bukti: "BPU-002",
        tanggal: "15-04-2026",
        volume: 11,
        harga_satuan: 120,
        pengeluaran: 1320,
      }),
    ],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  );

  assert.equal(mapped.length, 2);
  assert.deepEqual(
    mapped.map(({ unit_price, monthly_volumes }) => ({
      unit_price,
      monthly_volumes,
    })),
    [
      { unit_price: 100, monthly_volumes: [0, 0, 5, ...Array(9).fill(0)] },
      { unit_price: 120, monthly_volumes: [0, 0, 0, 11, ...Array(8).fill(0)] },
    ],
  );
  assert.deepEqual(
    mapped.map(({ annual_volume, annual_amount }) => ({
      annual_volume,
      annual_amount,
    })),
    [
      { annual_volume: 5, annual_amount: 500 },
      { annual_volume: 11, annual_amount: 1320 },
    ],
  );
  assert.ok(mapped.every((item) => item.has_bku_realization));
  assert.deepEqual(budgetItem.monthly_volumes, [0, 0, 11, ...Array(9).fill(0)]);
});

test("combines transactions with the same item and unit price into one row", () => {
  const mapped = applyBkuRealizationsToRkasItems(
    [budgetItem],
    [
      bkuTransaction(),
      bkuTransaction({
        no_bukti: "BPU-002",
        tanggal: "15-04-2026",
        volume: 11,
        harga_satuan: 100,
        pengeluaran: 1100,
      }),
    ],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  );

  assert.equal(mapped.length, 1);
  assert.deepEqual(mapped[0].monthly_volumes, [0, 0, 5, 11, ...Array(8).fill(0)]);
  assert.equal(mapped[0].unit_price, 100);
  assert.equal(mapped[0].annual_volume, 16);
});

test("keeps unrealized annual budget in its budget month before realized rows", () => {
  const mapped = applyBkuRealizationsToRkasItems(
    [budgetItem],
    [
      bkuTransaction(),
      bkuTransaction({
        no_bukti: "BPU-002",
        tanggal: "15-04-2026",
        volume: 3,
        harga_satuan: 100,
        pengeluaran: 300,
      }),
    ],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  );

  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].has_bku_remainder, true);
  assert.equal(mapped[0].unit_price, 100);
  assert.deepEqual(mapped[0].monthly_volumes, [0, 0, 3, ...Array(9).fill(0)]);
  assert.equal(mapped[0].annual_volume, 3);
  assert.equal(mapped[1].has_bku_realization, true);
  assert.deepEqual(mapped[1].monthly_volumes, [0, 0, 5, 3, ...Array(8).fill(0)]);
});

test("does not map realization before the first budgeted month", () => {
  const mapped = applyBkuRealizationsToRkasItems(
    [budgetItem],
    [
      bkuTransaction({
        tanggal: "15-02-2026",
        volume: 8,
        pengeluaran: 800,
      }),
    ],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  )[0];

  assert.deepEqual(mapped.monthly_volumes, budgetItem.monthly_volumes);
  assert.equal(mapped.unit_price, budgetItem.unit_price);
  assert.equal(mapped.has_bku_realization, undefined);
});

test("matches the same catalog item when its ARKAS row ID changed", () => {
  const mapped = applyBkuRealizationsToRkasItems(
    [budgetItem],
    [
      bkuTransaction({
        arkas_item_id: "rapbs-old",
        budget_id: "budget-old",
        tanggal: "15-04-2026",
        volume: 3,
        pengeluaran: 450,
        harga_satuan: 150,
      }),
    ],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  );

  assert.deepEqual(
    mapped.find((item) => item.has_bku_remainder).monthly_volumes,
    [0, 0, 8, ...Array(9).fill(0)],
  );
  const realized = mapped.find((item) => item.has_bku_realization);
  assert.deepEqual(realized.monthly_volumes, [0, 0, 0, 3, ...Array(8).fill(0)]);
  assert.equal(realized.unit_price, 150);
});

test("maps BNU receipts as BKU realizations", () => {
  const mapped = applyBkuRealizationsToRkasItems(
    [budgetItem],
    [
      bkuTransaction({
        no_bukti: "BNU01",
        volume: 11,
        pengeluaran: 1100,
      }),
    ],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  );

  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].has_bku_realization, true);
  assert.deepEqual(mapped[0].monthly_volumes, [0, 0, 11, ...Array(9).fill(0)]);
});

test("keeps all lines from the newest BKU revision without false remainder", () => {
  const julyBudgetItem = {
    ...budgetItem,
    monthly_volumes: Array.from({ length: 12 }, (_, index) =>
      index === 6 ? 63 : 0,
    ),
    monthly_amounts: Array.from({ length: 12 }, (_, index) =>
      index === 6 ? 6300 : 0,
    ),
  };
  const mapped = applyBkuRealizationsToRkasItems(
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
        tanggal: "15-08-2026",
        volume: 9,
        harga_satuan: 125,
        pengeluaran: 1125,
        source_updated_at: "2026-03-10T11:00:00",
      }),
    ],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  );

  assert.equal(mapped.length, 1);
  const [realized] = mapped;
  assert.equal(realized.has_bku_remainder, undefined);
  assert.equal(realized.has_bku_realization, true);
  assert.deepEqual(
    realized.monthly_volumes,
    [0, 0, 0, 0, 0, 0, 0, 63, 0, 0, 0, 0],
  );
  assert.equal(realized.unit_price, 125);
  assert.equal(realized.monthly_amounts[7], 7875);
});

test("ignores BKU from another fiscal scope", () => {
  const mapped = applyBkuRealizationsToRkasItems(
    [budgetItem],
    [bkuTransaction({ source_fund_id: "fund-2" })],
    { fiscalYear: 2026, sourceFundId: "fund-1", budgetId: "budget-active" },
  )[0];

  assert.deepEqual(mapped.monthly_volumes, budgetItem.monthly_volumes);
  assert.equal(mapped.has_bku_realization, undefined);
});
