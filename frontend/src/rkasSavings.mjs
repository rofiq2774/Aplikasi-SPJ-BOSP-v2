function normalizeCode(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeId(value) {
  return String(value || "").trim();
}

function itemKey(item) {
  const values = [
    normalizeId(item.fiscal_year),
    normalizeId(item.source_fund_id),
    normalizeId(item.budget_id),
    normalizeCode(item.kode_kegiatan || item.activity_code),
    normalizeCode(item.kode_rekening || item.account_code),
    normalizeId(item.arkas_item_id || item.item_id),
  ];
  return values.every(Boolean) ? JSON.stringify(values) : "";
}

function numberValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function annualTotals(item) {
  const monthlyVolumes = item.monthly_volumes || [];
  const volume =
    item.annual_volume == null
      ? monthlyVolumes.reduce(
          (total, monthVolume) => total + numberValue(monthVolume),
          0,
        )
      : numberValue(item.annual_volume);
  const monthlyAmounts = item.monthly_amounts || [];
  let amount = volume * numberValue(item.unit_price);
  if (monthlyAmounts.length === 12) {
    amount = monthlyAmounts.reduce(
      (total, monthAmount) => total + numberValue(monthAmount),
      0,
    );
  }
  if (item.annual_amount != null) amount = numberValue(item.annual_amount);
  return { volume, amount };
}

export function calculateRkasAnnualSavings(plannedItems, transactions) {
  const realizedByItem = new Map();
  for (const transaction of transactions) {
    const key = itemKey(transaction);
    if (!key) continue;
    const realized = realizedByItem.get(key) || {
      amount: 0,
      volume: 0,
      count: 0,
      id_barang: "",
    };
    realized.amount += numberValue(transaction.pengeluaran);
    realized.volume += numberValue(transaction.volume);
    realized.count += 1;
    if (!realized.id_barang) {
      realized.id_barang = normalizeId(transaction.id_barang);
    }
    realizedByItem.set(key, realized);
  }

  const plannedByItem = new Map();
  for (const item of plannedItems) {
    const key = itemKey(item);
    if (!key) continue;
    const revision = numberValue(item.revision);
    const existing = plannedByItem.get(key);
    if (!existing || revision >= existing.revision) {
      plannedByItem.set(key, {
        ...annualTotals(item),
        id_barang: normalizeId(item.id_barang),
        revision,
      });
    }
  }

  let savings = 0;
  let matchedTransactionCount = 0;
  let fullVolumeMatchCount = 0;
  for (const [key, planned] of plannedByItem) {
    const realized = realizedByItem.get(key);
    if (!realized) continue;
    if (
      planned.id_barang &&
      realized.id_barang &&
      planned.id_barang !== realized.id_barang
    ) {
      continue;
    }
    matchedTransactionCount += realized.count;
    if (Math.abs(planned.volume - realized.volume) <= 1e-9) {
      fullVolumeMatchCount += 1;
      savings += Math.max(0, planned.amount - realized.amount);
    }
  }
  return { savings, matchedTransactionCount, fullVolumeMatchCount };
}

export function calculateRkasPaguBalance(pagu, draftTotal) {
  const budget = numberValue(pagu);
  const total = numberValue(draftTotal);
  const paguDifference = Math.max(0, total - budget);
  const adjustedPagu = budget + paguDifference;
  return {
    paguDifference,
    adjustedPagu,
    remaining: Math.max(0, adjustedPagu - total),
  };
}

export function calculateRkasStagePercent(stageTotal, adjustedPagu) {
  const denominator = numberValue(adjustedPagu);
  return denominator > 0 ? (numberValue(stageTotal) / denominator) * 100 : 0;
}
