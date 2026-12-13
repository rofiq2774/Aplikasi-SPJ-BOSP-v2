import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateRkasAnnualSavings,
  calculateRkasPaguBalance,
  calculateRkasStagePercent,
} from "../src/rkasSavings.mjs";

const plannedItem = {
  fiscal_year: 2026,
  source_fund_id: "fund-1",
  budget_id: "budget-initial",
  activity_code: "K1",
  account_code: "R1",
  item_id: "rapbs-1",
  id_barang: "barang-1",
  annual_volume: 1,
  annual_amount: 105000,
  monthly_volumes: [1, ...Array(11).fill(0)],
  monthly_amounts: [105000, ...Array(11).fill(0)],
  unit_price: 105000,
};

const transaction = {
  fiscal_year: 2026,
  source_fund_id: "fund-1",
  budget_id: "budget-initial",
  kode_kegiatan: "K1",
  kode_rekening: "R1",
  arkas_item_id: "rapbs-1",
  id_barang: "barang-1",
  volume: 1,
  pengeluaran: 103500,
};

test("counts price savings only when realized volume equals annual plan", () => {
  assert.deepEqual(
    calculateRkasAnnualSavings([plannedItem], [transaction]),
    { savings: 1500, matchedTransactionCount: 1, fullVolumeMatchCount: 1 },
  );
  assert.deepEqual(
    calculateRkasAnnualSavings(
      [{
        ...plannedItem,
        annual_volume: 2,
        monthly_volumes: [2, ...Array(11).fill(0)],
      }],
      [transaction],
    ),
    { savings: 0, matchedTransactionCount: 1, fullVolumeMatchCount: 0 },
  );
});

test("keeps plan and realization scoped to the same budget revision and item", () => {
  const mismatched = [
    { ...transaction, fiscal_year: 2025 },
    { ...transaction, source_fund_id: "fund-2" },
    { ...transaction, budget_id: "budget-revision" },
    { ...transaction, arkas_item_id: "rapbs-2" },
    { ...transaction, id_barang: "barang-2" },
  ];

  assert.deepEqual(
    calculateRkasAnnualSavings([plannedItem], mismatched),
    { savings: 0, matchedTransactionCount: 0, fullVolumeMatchCount: 0 },
  );
});

test("aggregates eligible savings independently across revisions", () => {
  const revisedItem = {
    ...plannedItem,
    budget_id: "budget-revision",
    item_id: "rapbs-revision",
    annual_amount: 110000,
    monthly_amounts: [110000, ...Array(11).fill(0)],
    revision: 1,
  };
  const revisedTransaction = {
    ...transaction,
    budget_id: "budget-revision",
    arkas_item_id: "rapbs-revision",
    pengeluaran: 108000,
  };

  assert.deepEqual(
    calculateRkasAnnualSavings(
      [plannedItem, revisedItem],
      [transaction, revisedTransaction],
    ),
    { savings: 3500, matchedTransactionCount: 2, fullVolumeMatchCount: 2 },
  );
});

test("sums split BKU volumes and amounts before checking eligibility", () => {
  const splitTransactions = [
    { ...transaction, volume: 0.5, pengeluaran: 40000 },
    { ...transaction, volume: 0.5, pengeluaran: 63500 },
  ];

  assert.deepEqual(
    calculateRkasAnnualSavings([plannedItem], splitTransactions),
    { savings: 1500, matchedTransactionCount: 2, fullVolumeMatchCount: 1 },
  );
});

test("does not expose overspending as reusable savings", () => {
  assert.deepEqual(
    calculateRkasAnnualSavings(
      [plannedItem],
      [{ ...transaction, pengeluaran: 106000 }],
    ),
    { savings: 0, matchedTransactionCount: 1, fullVolumeMatchCount: 1 },
  );
});

test("adds Draft overage to pagu while preserving unused pagu", () => {
  assert.deepEqual(calculateRkasPaguBalance(100, 90), {
    paguDifference: 0,
    adjustedPagu: 100,
    remaining: 10,
  });
  assert.deepEqual(calculateRkasPaguBalance(100, 120), {
    paguDifference: 20,
    adjustedPagu: 120,
    remaining: 0,
  });
  assert.deepEqual(calculateRkasPaguBalance(164160000, 165322360), {
    paguDifference: 1162360,
    adjustedPagu: 165322360,
    remaining: 0,
  });
});

test("calculates stage percentages against the adjusted RKAS pagu", () => {
  assert.equal(
    Number(calculateRkasStagePercent(25406500, 154560000).toFixed(1)),
    16.4,
  );
  assert.equal(
    Number(calculateRkasStagePercent(7359000, 154560000).toFixed(1)),
    4.8,
  );
  assert.equal(calculateRkasStagePercent(25406500, 0), 0);
});
