import test from "node:test";
import assert from "node:assert/strict";
import {
  groupRkasContexts,
  latestActiveRkasContexts,
} from "../src/rkasContexts.mjs";

const contexts = [
  {
    fiscal_year: 2026,
    source_fund_id: "fund-1",
    source_fund_name: "BOS Reguler",
    budget_id: "budget-initial",
    revision: 0,
    is_active: false,
    is_approved: true,
  },
  {
    fiscal_year: 2026,
    source_fund_id: "fund-1",
    source_fund_name: "BOS Reguler",
    budget_id: "budget-revision",
    revision: 101,
    is_active: true,
    is_approved: false,
  },
  {
    fiscal_year: 2026,
    source_fund_id: "fund-1",
    source_fund_name: "BOS Reguler",
    budget_id: "budget-later-inactive",
    revision: 201,
    is_active: false,
    is_approved: true,
  },
  {
    fiscal_year: 2026,
    source_fund_id: "fund-2",
    source_fund_name: "BOS Kinerja",
    budget_id: "budget-inactive",
    revision: 0,
    is_active: false,
  },
  {
    fiscal_year: 2025,
    source_fund_id: "fund-3",
    source_fund_name: "BOS Reguler",
    budget_id: "legacy-budget",
    revision: 2,
    is_active: null,
  },
];

test("groups RKAS revisions and sorts their history by revision", () => {
  const groups = groupRkasContexts(contexts);

  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups[1].contexts.map(({ budget_id }) => budget_id),
    ["budget-initial", "budget-revision", "budget-later-inactive"],
  );
  assert.equal(groups[1].activeContext.budget_id, "budget-revision");
  assert.equal(groups[1].activeContext.is_approved, false);
  assert.equal(groups[0].activeContext, null);
  assert.equal(groups[2].activeContext, null);
});

test("shows one latest active RKAS context per year and source fund", () => {
  assert.deepEqual(
    latestActiveRkasContexts(contexts).map(({ budget_id }) => budget_id),
    ["budget-revision"],
  );
});
