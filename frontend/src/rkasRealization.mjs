import { parseTanggalToDate } from "./dateUtils.mjs";
import { draftRkasBkuIdentityMatches } from "./rkasDraftItems.mjs";

function normalized(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function numeric(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function transactionItemKey(transaction, index) {
  const receipt = normalized(transaction.no_bukti);
  if (!receipt) return `row:${index}`;
  const item =
    normalized(transaction.id_barang) ||
    normalized(transaction.arkas_item_id) ||
    normalized(transaction.uraian);
  if (!item) return `row:${index}`;
  return JSON.stringify([
    transaction.fiscal_year,
    normalized(transaction.source_fund_id),
    receipt,
    item,
    normalized(transaction.tanggal),
    normalized(transaction.kode_rekening),
    normalized(transaction.kode_kegiatan),
  ]);
}

function transactionUpdatedAt(transaction) {
  return String(
    transaction.source_updated_at || transaction.arkas_updated_at || "",
  ).trim();
}

export function enrichBkuActivityNames(transactions, activities) {
  const activityNames = new Map();
  for (const activity of activities || []) {
    const code = normalized(activity.kode_kegiatan);
    const name = String(activity.nama_kegiatan || "").trim();
    if (code && name && !activityNames.has(code)) {
      activityNames.set(code, name);
    }
  }
  return (transactions || []).map((transaction) => ({
    ...transaction,
    nama_kegiatan:
      String(transaction.nama_kegiatan || "").trim() ||
      activityNames.get(normalized(transaction.kode_kegiatan)) ||
      "",
  }));
}

function deduplicateTransactions(transactions, currentBudgetId) {
  const grouped = new Map();
  transactions.forEach((transaction, index) => {
    const key = transactionItemKey(transaction, index);
    let versions = grouped.get(key);
    if (!versions) {
      versions = new Map();
      grouped.set(key, versions);
    }
    const budgetId = String(transaction.budget_id || "");
    let version = versions.get(budgetId);
    if (!version) {
      version = { budgetId, updatedAt: "", transactions: [] };
      versions.set(budgetId, version);
    }
    version.transactions.push(transaction);
    const updatedAt = transactionUpdatedAt(transaction);
    if (updatedAt > version.updatedAt) version.updatedAt = updatedAt;
  });

  return [...grouped.values()].flatMap((versions) => {
    let latest = null;
    for (const version of versions.values()) {
      if (
        !latest ||
        version.updatedAt > latest.updatedAt ||
        (version.updatedAt === latest.updatedAt &&
          String(version.budgetId) === String(currentBudgetId || "") &&
          String(latest.budgetId) !== String(currentBudgetId || ""))
      ) {
        latest = version;
      }
    }
    return latest?.transactions || [];
  });
}

function baseItemIdentity(item) {
  return {
    activity_name: item.activity_name,
    account_code: item.account_code,
    id_barang: item.id_barang,
    item_name: item.source_description || item.description || item.nama_barang,
    unit: item.unit,
  };
}

function transactionBudgetMonth(transaction) {
  for (const field of ["budget_month", "rkas_month", "bulan_rencana"]) {
    const month = Number(transaction[field]);
    if (Number.isInteger(month) && month >= 1 && month <= 12) return month - 1;
  }
  return null;
}

function eligibleBudgetMonths(item, transactionMonth, referenceMonth) {
  const plannedVolumes = item.monthly_volumes || [];
  if (referenceMonth !== null) {
    return referenceMonth <= transactionMonth &&
      numeric(plannedVolumes[referenceMonth]) > 0
      ? [referenceMonth]
      : [];
  }
  const months = [];
  for (let month = transactionMonth; month >= 0; month -= 1) {
    if (numeric(plannedVolumes[month]) > 0) months.push(month);
  }
  return months;
}

function transactionMatchesBudgetItem(transaction, item) {
  return draftRkasBkuIdentityMatches(
    {
      activity_name: transaction.nama_kegiatan,
      account_code: transaction.kode_rekening,
      id_barang: transaction.id_barang,
      item_name: transaction.nama_barang || transaction.uraian,
      unit: transaction.satuan,
    },
    baseItemIdentity(item),
  );
}

function transactionUnitPrice(transaction) {
  const price = Number(transaction.harga_satuan);
  if (Number.isFinite(price) && price > 0) return normalizedPrice(price);
  const amount = Number(transaction.pengeluaran);
  const volume = numeric(transaction.volume);
  return volume > 0 && Number.isFinite(amount) && amount > 0
    ? normalizedPrice(amount / volume)
    : 0;
}

function chooseBudgetItem(
  baseItems,
  transaction,
  transactionMonth,
  referenceMonth,
  remaining,
) {
  const referenceId = normalized(transaction.arkas_item_id);
  if (referenceId) {
    const matches = baseItems.filter(
      (item) => normalized(item.item_id) === referenceId,
    );
    return matches.length === 1 ? matches[0] : null;
  }

  const matches = baseItems
    .filter((item) => transactionMatchesBudgetItem(transaction, item))
    .sort((left, right) =>
      normalized(left.item_id).localeCompare(normalized(right.item_id)),
    );
  const eligible = matches.filter((item) =>
    eligibleBudgetMonths(item, transactionMonth, referenceMonth).length,
  );
  const hasRemaining = (item) =>
    eligibleBudgetMonths(item, transactionMonth, referenceMonth).some(
      (month) => numeric(remaining.get(item)?.[month]) > 0,
    );
  const price = transactionUnitPrice(transaction);
  return (
    eligible.find(
      (item) =>
        normalizedPrice(item.unit_price) === normalizedPrice(price) &&
        hasRemaining(item),
    ) ||
    eligible.find(hasRemaining) ||
    eligible[0] ||
    null
  );
}

function normalizedPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) ? Number(price.toFixed(2)) : 0;
}

function allocateRealization(item, transaction, transactionMonth, referenceMonth, remaining) {
  const budgetMonths = eligibleBudgetMonths(
    item,
    transactionMonth,
    referenceMonth,
  );
  if (!budgetMonths.length) return null;

  const volume = numeric(transaction.volume);
  if (volume <= 0) return null;
  const remainingByMonth = remaining.get(item);
  let volumeLeft = volume;
  const allocations = [];
  for (const month of budgetMonths) {
    const allocatedVolume = Math.min(
      numeric(remainingByMonth[month]),
      volumeLeft,
    );
    if (allocatedVolume <= 0) continue;
    remainingByMonth[month] -= allocatedVolume;
    volumeLeft -= allocatedVolume;
    allocations.push({
      month,
      volume: allocatedVolume,
      overVolume: false,
    });
    if (volumeLeft <= 0) break;
  }

  const overVolume = volumeLeft > 0;
  if (overVolume) {
    allocations.push({
      month: budgetMonths[budgetMonths.length - 1],
      volume: volumeLeft,
      overVolume: true,
    });
  }

  const reportedAmount =
    transaction.pengeluaran === null ||
    transaction.pengeluaran === undefined ||
    transaction.pengeluaran === ""
      ? null
      : Number(transaction.pengeluaran);
  const reportedPrice =
    transaction.harga_satuan === null ||
    transaction.harga_satuan === undefined ||
    transaction.harga_satuan === ""
      ? null
      : Number(transaction.harga_satuan);
  const amount =
    reportedAmount !== null &&
    Number.isFinite(reportedAmount) &&
    reportedAmount > 0
      ? reportedAmount
      : volume * (Number.isFinite(reportedPrice) ? reportedPrice : 0);
  const unitPrice = normalizedPrice(
    Number.isFinite(reportedPrice) && reportedPrice > 0
      ? reportedPrice
      : amount / volume,
  );
  let amountLeft = amount;
  const realizationAllocations = allocations.map((allocation, index) => {
    const allocationAmount =
      index === allocations.length - 1
        ? amountLeft
        : amount * (allocation.volume / volume);
    amountLeft -= allocationAmount;
    return {
      budget_month: allocation.month + 1,
      volume: allocation.volume,
      amount: allocationAmount,
      over_volume: allocation.overVolume,
    };
  });

  return {
    volume,
    amount,
    unitPrice,
    overVolume,
    allocations: realizationAllocations,
    detail: {
      no_bukti: String(transaction.no_bukti || ""),
      tanggal: String(transaction.tanggal || ""),
      transaction_month: transactionMonth + 1,
      volume,
      unit_price: unitPrice,
      amount,
      allocations: realizationAllocations,
    },
  };
}

export function calculateRkasDraftMonthAmount(item, monthIndex) {
  const volume = numeric(item?.monthly_volumes?.[monthIndex]);
  const unitPrice = numeric(item?.unit_price);
  const base = item?._base_item || item;
  if (!Array.isArray(base?.bku_realization_monthly_volumes)) {
    return volume * unitPrice;
  }
  const realizedVolume = numeric(
    base.bku_realization_monthly_volumes[monthIndex],
  );
  const realizedAmount = numeric(
    base.bku_realization_monthly_amounts?.[monthIndex],
  );
  return Math.max(0, volume - realizedVolume) * unitPrice + realizedAmount;
}

export function calculateRkasDraftLineAmount(item) {
  return Array.from({ length: 12 }, (_, monthIndex) =>
    calculateRkasDraftMonthAmount(item, monthIndex),
  ).reduce((total, amount) => total + amount, 0);
}

export function applyBkuRealizationsToRkasItems(
  baseItems,
  transactions,
  { fiscalYear, sourceFundId, budgetId } = {},
) {
  const mappedItems = baseItems.map((item) => ({
    ...item,
    monthly_volumes: [...(item.monthly_volumes || Array(12).fill(0))],
    monthly_amounts: [...(item.monthly_amounts || Array(12).fill(0))],
  }));
  const remainingVolumes = new Map(
    mappedItems.map((item) => [
      item,
      item.monthly_volumes.map(numeric),
    ]),
  );
  const realizations = new Map(
    mappedItems.map((item) => [
      item,
      {
        monthlyVolumes: Array(12).fill(0),
        monthlyAmounts: Array(12).fill(0),
        details: [],
        overVolumeMonths: new Set(),
      },
    ]),
  );

  const scopedTransactions = (transactions || []).filter(
    (transaction) =>
      Number(transaction.fiscal_year) === Number(fiscalYear) &&
      String(transaction.source_fund_id || "").trim() ===
        String(sourceFundId || "").trim() &&
      numeric(transaction.pengeluaran) > 0 &&
      numeric(transaction.penerimaan) <= 0,
  );

  const orderedTransactions = deduplicateTransactions(
    scopedTransactions,
    budgetId,
  ).sort((left, right) => {
    const leftDate = parseTanggalToDate(String(left.tanggal || ""));
    const rightDate = parseTanggalToDate(String(right.tanggal || ""));
    return (
      (leftDate?.getTime() || 0) - (rightDate?.getTime() || 0) ||
      normalized(left.no_bukti).localeCompare(normalized(right.no_bukti))
    );
  });
  for (const transaction of orderedTransactions) {
    const date = parseTanggalToDate(String(transaction.tanggal || ""));
    if (!date || date.getFullYear() !== Number(fiscalYear)) continue;
    const transactionMonth = date.getMonth();
    const referenceMonth = transactionBudgetMonth(transaction);
    if (
      referenceMonth !== null &&
      transactionMonth < referenceMonth
    ) {
      continue;
    }
    const item = chooseBudgetItem(
      mappedItems,
      transaction,
      transactionMonth,
      referenceMonth,
      remainingVolumes,
    );
    if (!item) continue;
    const realization = allocateRealization(
      item,
      transaction,
      transactionMonth,
      referenceMonth,
      remainingVolumes,
    );
    if (!realization) continue;
    const itemRealizations = realizations.get(item);
    itemRealizations.details.push(realization.detail);
    for (const allocation of realization.allocations) {
      const monthIndex = allocation.budget_month - 1;
      itemRealizations.monthlyVolumes[monthIndex] += allocation.volume;
      itemRealizations.monthlyAmounts[monthIndex] += allocation.amount;
      if (allocation.over_volume) {
        itemRealizations.overVolumeMonths.add(monthIndex + 1);
      }
    }
  }

  return mappedItems.map((item) => {
    const realization = realizations.get(item);
    const remainderVolumes = remainingVolumes.get(item);
    const realized = realization.details.length > 0;
    const annualRealizedVolume = realization.monthlyVolumes.reduce(
      (total, volume) => total + volume,
      0,
    );
    const annualRealizedAmount = realization.monthlyAmounts.reduce(
      (total, amount) => total + amount,
      0,
    );
    const monthlyVolumes = remainderVolumes.map(
      (volume, monthIndex) =>
        volume + realization.monthlyVolumes[monthIndex],
    );
    const monthlyAmounts = monthlyVolumes.map(
      (_, monthIndex) =>
        remainderVolumes[monthIndex] * numeric(item.unit_price) +
        realization.monthlyAmounts[monthIndex],
    );
    return {
      ...item,
      monthly_volumes: monthlyVolumes,
      monthly_amounts: monthlyAmounts,
      annual_volume: monthlyVolumes.reduce((total, volume) => total + volume, 0),
      annual_amount: monthlyAmounts.reduce((total, amount) => total + amount, 0),
      bku_realization_monthly_volumes: realization.monthlyVolumes,
      bku_realization_monthly_amounts: realization.monthlyAmounts,
      bku_realization_annual_volume: annualRealizedVolume,
      bku_realization_annual_amount: annualRealizedAmount,
      bku_realization_price_difference:
        annualRealizedVolume * numeric(item.unit_price) -
        annualRealizedAmount,
      bku_remainder_monthly_volumes: remainderVolumes,
      bku_realization_details: realization.details,
      bku_over_volume_months: [...realization.overVolumeMonths],
      has_bku_realization: realized,
      has_bku_remainder: remainderVolumes.some((volume) => volume > 0),
    };
  });
}
