function numberValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function calculateRkasPaguBalance(pagu, draftTotal) {
  const budget = numberValue(pagu);
  const total = numberValue(draftTotal);
  const paguDifference = Math.max(0, total - budget);
  return {
    paguDifference,
    adjustedPagu: budget,
    remaining: Math.max(0, budget - total),
  };
}

export function calculateRkasStagePercent(stageTotal, adjustedPagu) {
  const denominator = numberValue(adjustedPagu);
  return denominator > 0 ? (numberValue(stageTotal) / denominator) * 100 : 0;
}
