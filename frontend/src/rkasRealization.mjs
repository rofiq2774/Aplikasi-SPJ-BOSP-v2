import { parseTanggalToDate } from "./dateUtils.mjs";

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

function matchBaseItem(baseItems, transaction) {
  const arkasItemId = normalized(transaction.arkas_item_id);
  if (arkasItemId) {
    const directMatches = baseItems.filter(
      (item) => normalized(item.item_id) === arkasItemId,
    );
    if (directMatches.length === 1) return directMatches[0];
    if (directMatches.length > 1) return null;
  }

  const itemId = normalized(transaction.id_barang);
  const accountCode = normalized(transaction.kode_rekening);
  const activityCode = normalized(transaction.kode_kegiatan);
  if (itemId) {
    const matches = baseItems.filter((item) => {
      if (normalized(item.id_barang) !== itemId) return false;
      const baseAccountCode = normalized(item.account_code);
      const baseActivityCode = normalized(item.activity_code);
      return (
        (!accountCode || !baseAccountCode || accountCode === baseAccountCode) &&
        (!activityCode || !baseActivityCode || activityCode === baseActivityCode)
      );
    });
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
  }

  const description = normalized(transaction.uraian);
  if (!accountCode || !activityCode || !description) return null;
  const exactMatches = baseItems.filter(
    (item) =>
      normalized(item.account_code) === accountCode &&
      normalized(item.activity_code) === activityCode &&
      normalized(item.description) === description,
  );
  return exactMatches.length === 1 ? exactMatches[0] : null;
}

function remainingBudgetVolumes(item, priceGroups) {
  const remaining = (item.monthly_volumes || Array(12).fill(0)).map(numeric);
  for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
    let realizedVolume = [...priceGroups.values()].reduce(
      (total, realization) =>
        total + (realization.monthlyVolumes[monthIndex] || 0),
      0,
    );
    for (
      let budgetMonthIndex = monthIndex;
      budgetMonthIndex >= 0 && realizedVolume > 0;
      budgetMonthIndex -= 1
    ) {
      const appliedVolume = Math.min(
        remaining[budgetMonthIndex],
        realizedVolume,
      );
      remaining[budgetMonthIndex] -= appliedVolume;
      realizedVolume -= appliedVolume;
    }
  }
  return remaining;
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
  const baseItemBySource = new Map(
    baseItems.map((item, index) => [item, mappedItems[index]]),
  );
  const realizations = new Map();

  const scopedTransactions = (transactions || []).filter(
    (transaction) =>
      Number(transaction.fiscal_year) === Number(fiscalYear) &&
      String(transaction.source_fund_id || "").trim() ===
        String(sourceFundId || "").trim(),
  );

  for (const transaction of deduplicateTransactions(
    scopedTransactions,
    budgetId,
  )) {
    const date = parseTanggalToDate(String(transaction.tanggal || ""));
    if (!date || date.getFullYear() !== Number(fiscalYear)) continue;

    const volume = numeric(transaction.volume);
    if (volume <= 0) continue;

    const baseItem = matchBaseItem(baseItems, transaction);
    if (!baseItem) continue;
    const budgetMonths = (baseItem.monthly_volumes || [])
      .map((budgetVolume, index) =>
        numeric(budgetVolume) > 0 ? index + 1 : null,
      )
      .filter((month) => month !== null);
    if (!budgetMonths.length || date.getMonth() + 1 < budgetMonths[0]) continue;

    const reportedUnitPrice =
      transaction.harga_satuan === null ||
      transaction.harga_satuan === undefined ||
      transaction.harga_satuan === ""
        ? null
        : Number(transaction.harga_satuan);
    const reportedAmount =
      transaction.pengeluaran === null ||
      transaction.pengeluaran === undefined ||
      transaction.pengeluaran === ""
        ? null
        : Number(transaction.pengeluaran);
    const unitPrice =
      reportedUnitPrice !== null &&
      Number.isFinite(reportedUnitPrice) &&
      (reportedUnitPrice !== 0 || reportedAmount === 0)
        ? reportedUnitPrice
        : reportedAmount !== null &&
            Number.isFinite(reportedAmount) &&
            reportedAmount !== 0
          ? reportedAmount / volume
          : 0;
    if (unitPrice < 0) continue;
    const normalizedPrice = Number(unitPrice.toFixed(2));
    const amount =
      reportedAmount !== null &&
      Number.isFinite(reportedAmount) &&
      (reportedAmount !== 0 || normalizedPrice === 0)
        ? reportedAmount
        : volume * normalizedPrice;
    const monthIndex = date.getMonth();
    const mappedItem = baseItemBySource.get(baseItem);
    let priceGroups = realizations.get(mappedItem);
    if (!priceGroups) {
      priceGroups = new Map();
      realizations.set(mappedItem, priceGroups);
    }
    let realization = priceGroups.get(normalizedPrice);
    if (!realization) {
      realization = {
        unitPrice: normalizedPrice,
        monthlyVolumes: Array(12).fill(0),
        monthlyAmounts: Array(12).fill(0),
        totalVolume: 0,
        totalAmount: 0,
      };
      priceGroups.set(normalizedPrice, realization);
    }
    realization.monthlyVolumes[monthIndex] += volume;
    realization.monthlyAmounts[monthIndex] += amount;
    realization.totalVolume += volume;
    realization.totalAmount += amount;
  }

  return mappedItems.flatMap((item) => {
    const priceGroups = realizations.get(item);
    if (!priceGroups) return [item];
    const remainingVolumes = remainingBudgetVolumes(item, priceGroups);
    const remainingVolume = remainingVolumes.reduce(
      (total, volume) => total + volume,
      0,
    );
    const remainingItem =
      remainingVolume > 0
        ? {
            ...item,
            monthly_volumes: remainingVolumes,
            monthly_amounts: remainingVolumes.map(
              (volume) => volume * numeric(item.unit_price),
            ),
            annual_volume: remainingVolume,
            annual_amount: remainingVolume * numeric(item.unit_price),
            has_bku_realization: false,
            has_bku_remainder: true,
          }
        : null;
    const realizedItems = [...priceGroups.values()]
      .sort((left, right) => left.unitPrice - right.unitPrice)
      .map((realization) => ({
        ...item,
        monthly_volumes: realization.monthlyVolumes,
        monthly_amounts: realization.monthlyAmounts,
        annual_volume: realization.totalVolume,
        annual_amount: realization.totalAmount,
        unit_price: realization.unitPrice,
        has_bku_realization: true,
        bku_realization_price: realization.unitPrice,
      }));
    return remainingItem ? [remainingItem, ...realizedItems] : realizedItems;
  });
}
