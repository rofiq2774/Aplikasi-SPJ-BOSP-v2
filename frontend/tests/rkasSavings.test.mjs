import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateRkasPaguBalance,
  calculateRkasStagePercent,
} from "../src/rkasSavings.mjs";

test("counts BKU price savings once through the Draft total", () => {
  assert.deepEqual(calculateRkasPaguBalance(1100, 1000), {
    paguDifference: 0,
    adjustedPagu: 1100,
    remaining: 100,
  });
});

test("does not increase pagu to hide an uncovered Draft overage", () => {
  assert.deepEqual(calculateRkasPaguBalance(100, 90), {
    paguDifference: 0,
    adjustedPagu: 100,
    remaining: 10,
  });
  assert.deepEqual(calculateRkasPaguBalance(100, 120), {
    paguDifference: 20,
    adjustedPagu: 100,
    remaining: 0,
  });
  assert.deepEqual(calculateRkasPaguBalance(164160000, 166059066), {
    paguDifference: 1899066,
    adjustedPagu: 164160000,
    remaining: 0,
  });
});

test("calculates stage percentages against the original RKAS pagu", () => {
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
