export function appendMissingDraftRkasBaseItems(
  draftItems,
  baseItems,
  findBaseItem,
  createDraftItems,
) {
  const representedBaseItems = new Set(
    draftItems.map((item) => findBaseItem(item)).filter(Boolean),
  );
  const missingBaseItems = baseItems.filter(
    (item) => !representedBaseItems.has(item),
  );

  return {
    items: [...draftItems, ...createDraftItems(missingBaseItems)],
    addedCount: missingBaseItems.length,
  };
}

export function filterActiveDraftRkasItems(items, isRemoved) {
  return items.filter((item) => !isRemoved(item));
}

export function draftRkasDuplicateMatches(left, right) {
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase();
  const identityId = (item) =>
    normalize(
      item.id_barang ||
        item.source_snapshot?.id_barang ||
        item._base_item?.id_barang,
    );
  const identityNames = (item) =>
    [
      item.source_snapshot?.item_name,
      item.source_snapshot?.display_item_name,
      item.source_snapshot?.source_description,
      item._base_item?.source_description,
      item.nama_barang,
    ]
      .map(normalize)
      .filter(Boolean);
  const leftPrice =
    left.unit_price === null ||
    left.unit_price === undefined ||
    left.unit_price === ""
      ? null
      : Number(left.unit_price);
  const rightPrice =
    right.unit_price === null ||
    right.unit_price === undefined ||
    right.unit_price === ""
      ? null
      : Number(right.unit_price);
  const sameItemId =
    identityId(left) !== "" && identityId(left) === identityId(right);
  const rightNames = identityNames(right);
  const sameItemName = identityNames(left).some((name) =>
    rightNames.includes(name),
  );
  const leftAccount =
    left.kode_rekening ||
    left.source_snapshot?.account_code ||
    left._base_item?.account_code;
  const rightAccount =
    right.kode_rekening ||
    right.source_snapshot?.account_code ||
    right._base_item?.account_code;
  return (
    Boolean(left.has_bku_realization) === Boolean(right.has_bku_realization) &&
    Boolean(left.has_bku_remainder) === Boolean(right.has_bku_remainder) &&
    normalize(left.activity_name) !== "" &&
    normalize(left.activity_name) === normalize(right.activity_name) &&
    normalize(leftAccount) !== "" &&
    normalize(leftAccount) === normalize(rightAccount) &&
    (sameItemId || sameItemName) &&
    normalize(left.satuan) !== "" &&
    normalize(left.satuan) === normalize(right.satuan) &&
    leftPrice !== null &&
    rightPrice !== null &&
    Number.isFinite(leftPrice) &&
    leftPrice === rightPrice
  );
}

export function draftRkasArkasName(item) {
  const sourceName = String(item?._base_item?.source_description ?? "").trim();
  return sourceName || String(item?.nama_barang ?? "").trim();
}

export function draftRkasSearchText(item) {
  return [
    item.activity_name,
    item.explanation,
    item.kode_rekening,
    item.nama_barang,
    draftRkasArkasName(item),
    item.nama_barang_custom,
    item.id_barang,
    item.satuan,
  ]
    .join(" ")
    .toLocaleLowerCase();
}

export function draftRkasBarangScopePriority(reference, context) {
  if (!context) return [0, 0, 0];
  const sameYear =
    Number(reference.fiscal_year) === Number(context.fiscal_year);
  const sameFund =
    String(reference.source_fund_id || "") ===
    String(context.source_fund_id || "");
  const priority = sameYear && sameFund ? 0 : sameYear ? 1 : sameFund ? 2 : 3;
  const yearDistance = Math.abs(
    Number(reference.fiscal_year) - Number(context.fiscal_year),
  );
  return [priority, yearDistance, sameFund ? 0 : 1];
}

function compareDraftRkasBarangReferences(left, right, context) {
  const leftPriority = draftRkasBarangScopePriority(left, context);
  const rightPriority = draftRkasBarangScopePriority(right, context);
  for (let index = 0; index < leftPriority.length; index += 1) {
    if (leftPriority[index] !== rightPriority[index]) {
      return leftPriority[index] - rightPriority[index];
    }
  }
  return String(left.nama_barang || "").localeCompare(
    String(right.nama_barang || ""),
    "id",
  );
}

export function sortDraftRkasBarangReferences(references, context) {
  return [...references].sort((left, right) =>
    compareDraftRkasBarangReferences(left, right, context),
  );
}

export function replaceDraftRkasReferenceScope(
  references,
  replacements,
  context,
) {
  const fiscalYear = Number(context.fiscal_year);
  const sourceFundId = String(context.source_fund_id || "");
  return [
    ...references.filter(
      (reference) =>
        Number(reference.fiscal_year) !== fiscalYear ||
        String(reference.source_fund_id || "") !== sourceFundId,
    ),
    ...replacements,
  ];
}

export function filterDraftRkasReferencesForContext(references, context) {
  if (!context) return [];
  return references.filter(
    (reference) =>
      Number(reference.fiscal_year) === Number(context.fiscal_year) &&
      String(reference.source_fund_id || "") ===
        String(context.source_fund_id || ""),
  );
}

export function findDraftRkasReferenceForBaseItem(
  baseItem,
  references,
  context,
) {
  if (!baseItem) return null;
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
  const accountCode = normalize(baseItem.account_code);
  const itemId = normalize(baseItem.id_barang);
  if (!itemId) return null;
  const scopedReferences = context
    ? references.filter(
        (reference) =>
          Number(reference.fiscal_year) === Number(context.fiscal_year) &&
          String(reference.source_fund_id || "") ===
            String(context.source_fund_id || ""),
      )
    : references;

  let best = null;
  for (const reference of scopedReferences) {
    if (
      normalize(reference.id_barang) !== itemId ||
      (accountCode && normalize(reference.kode_rekening) !== accountCode)
    ) {
      continue;
    }
    if (
      !best ||
      compareDraftRkasBarangReferences(reference, best, context) < 0
    ) {
      best = reference;
    }
  }
  return best;
}

export function hasDraftRkasDuplicate(items, candidate, isRemoved) {
  return items.some(
    (item) =>
      (item.master_barang_arkas_id != null ||
        item.source_item_id ||
        item.source_snapshot) &&
      !isRemoved(item) &&
      draftRkasDuplicateMatches(item, candidate),
  );
}

export function findDraftRkasBaseItemBySourceId(
  item,
  baseItems,
  getBaseIdentity,
) {
  const sourceItemId = String(item?.source_item_id ?? "").trim();
  if (!sourceItemId) return null;
  const matches = baseItems.filter(
    (base) =>
      String(base.item_id ?? "").trim() === sourceItemId &&
      draftRkasSyncIdentityMatches(
        item.source_snapshot || item,
        getBaseIdentity(base),
      ),
  );
  return matches.length === 1 ? matches[0] : null;
}

export function draftRkasSourceIdentity(
  baseItem,
  displayItemName,
  referenceId = null,
) {
  return {
    activity_name: baseItem?.activity_name || "",
    account_code: baseItem?.account_code || "",
    id_barang: baseItem?.id_barang || "",
    item_name: baseItem?.source_description || "",
    display_item_name:
      displayItemName || baseItem?.source_description || "",
    reference_id: referenceId,
    unit: baseItem?.unit || "",
    unit_price: baseItem?.unit_price,
  };
}

export function draftRkasIdentityForMatching(item) {
  return item?._removed || item?.is_removed
    ? item
    : item?.source_snapshot || item;
}

export function draftRkasSyncIdentityMatches(left, right) {
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
  const normalizePrice = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const price = Number(value);
    return Number.isFinite(price) ? price : null;
  };
  const leftPrice = normalizePrice(left?.unit_price);
  const rightPrice = normalizePrice(right?.unit_price);
  const sameItemId =
    normalize(left?.id_barang) !== "" &&
    normalize(left?.id_barang) === normalize(right?.id_barang);
  const leftNames = [
    left?.item_name,
    left?.display_item_name,
    left?.nama_barang,
    left?.source_description,
  ]
    .map(normalize)
    .filter(Boolean);
  const rightNames = [
    right?.item_name,
    right?.display_item_name,
    right?.nama_barang,
    right?.source_description,
  ]
    .map(normalize)
    .filter(Boolean);
  const sameItemName = leftNames.some((name) => rightNames.includes(name));
  return (
    normalize(left?.activity_name) !== "" &&
    normalize(left?.activity_name) === normalize(right?.activity_name) &&
    normalize(left?.account_code || left?.kode_rekening) !== "" &&
    normalize(left?.account_code || left?.kode_rekening) ===
      normalize(right?.account_code || right?.kode_rekening) &&
    (sameItemId || sameItemName) &&
    normalize(left?.unit || left?.satuan) !== "" &&
    normalize(left?.unit || left?.satuan) ===
      normalize(right?.unit || right?.satuan) &&
    leftPrice !== null &&
    rightPrice !== null &&
    leftPrice === rightPrice
  );
}

export function draftRkasBkuIdentityMatches(left, right) {
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
  const sameItemId =
    normalize(left?.id_barang) !== "" &&
    normalize(left?.id_barang) === normalize(right?.id_barang);
  const leftNames = [
    left?.item_name,
    left?.display_item_name,
    left?.nama_barang,
    left?.source_description,
  ]
    .map(normalize)
    .filter(Boolean);
  const rightNames = [
    right?.item_name,
    right?.display_item_name,
    right?.nama_barang,
    right?.source_description,
  ]
    .map(normalize)
    .filter(Boolean);
  return (
    normalize(left?.activity_name) !== "" &&
    normalize(left?.activity_name) === normalize(right?.activity_name) &&
    normalize(left?.account_code || left?.kode_rekening) !== "" &&
    normalize(left?.account_code || left?.kode_rekening) ===
      normalize(right?.account_code || right?.kode_rekening) &&
    (sameItemId || leftNames.some((name) => rightNames.includes(name))) &&
    normalize(left?.unit || left?.satuan) !== "" &&
    normalize(left?.unit || left?.satuan) ===
      normalize(right?.unit || right?.satuan)
  );
}

export function hasDraftRkasPriceChange(draftPrice, sourcePrice) {
  const normalize = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  };
  return normalize(draftPrice) !== normalize(sourcePrice);
}

export function reconcileDeletedDraftRkasItemsAfterSync(items, findBaseItem) {
  let removedCount = 0;
  const resolvedItems = items.map((item) => {
    const base = findBaseItem(item);
    const hasSourceVolume = Boolean(
      base?.monthly_volumes.some((volume) => Number(volume) > 0),
    );
    const hasDraftVolume = item.monthly_volumes.some(
      (volume) => Number(volume) > 0,
    );
    return {
      item,
      base,
      wasRemoved:
        Boolean(item._removed || item.is_removed) ||
        (!hasDraftVolume && hasSourceVolume),
    };
  });
  const representedBaseItems = new Set();
  const duplicateActiveRows = new Set();
  for (const resolved of resolvedItems) {
    const { base, wasRemoved } = resolved;
    if (
      !base ||
      wasRemoved ||
      base.has_bku_realization ||
      base.has_bku_remainder
    ) {
      continue;
    }
    if (representedBaseItems.has(base)) {
      duplicateActiveRows.add(resolved);
    } else {
      representedBaseItems.add(base);
    }
  }
  const updatedItems = [];
  for (const resolved of resolvedItems) {
    const { item, wasRemoved } = resolved;
    if (duplicateActiveRows.has(resolved) || wasRemoved) {
      removedCount += 1;
      continue;
    }
    updatedItems.push(item);
  }

  return { items: updatedItems, removedCount };
}

export function buildDraftRkasExcelRows(items, isRemoved) {
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return items
    .filter((item) =>
      (item?.master_barang_arkas_id ||
        item?.source_item_id ||
        item?._base_item) &&
      !isRemoved(item),
    )
    .map((item) => {
      const unitPrice = Number(item.unit_price) || 0;
      const volumes = Array.isArray(item.monthly_volumes)
        ? item.monthly_volumes
        : [];
      const row = {
        "Nama Kegiatan": item.activity_name || "",
        "Penjelasan Kegiatan": item.explanation || "",
        "Kode Rekening": item.kode_rekening || "",
        "Nama Barang/Jasa sesuai ARKAS": draftRkasArkasName(item),
        "Nama Barang/Jasa Custom": item.nama_barang_custom || "",
      };
      months.forEach((month, index) => {
        const monthlyVolume = Number(volumes[index]) || 0;
        row[`Volume ${month}`] = monthlyVolume === 0 ? null : monthlyVolume;
      });
      const realizedVolumes =
        item._base_item?.bku_realization_monthly_volumes || [];
      const realizedAmounts =
        item._base_item?.bku_realization_monthly_amounts || [];
      const amount = volumes.reduce((total, volume, index) => {
        const plannedVolume = Number(volume) || 0;
        const realizedVolume = Number(realizedVolumes[index]) || 0;
        const realizedAmount = Number(realizedAmounts[index]) || 0;
        return (
          total +
          Math.max(0, plannedVolume - realizedVolume) * unitPrice +
          realizedAmount
        );
      }, 0);
      row.Satuan = item.satuan || "";
      row["Harga Satuan"] = unitPrice;
      row.Harga = amount;
      return row;
    });
}

export function draftRkasSourceItemKey(item) {
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase();
  const itemId = String(item.item_id || "").trim();
  if (itemId) return `id:${itemId}`;
  return JSON.stringify([
    "row",
    normalize(item.activity_code),
    normalize(item.activity_name),
    normalize(item.account_code),
    normalize(item.id_barang),
    normalize(item.unit),
    Number(item.unit_price) || 0,
    Number(item.annual_volume) || 0,
    Number(item.annual_amount) || 0,
  ]);
}

export function selectActiveDraftRowForBase(
  base,
  savedDraftRows,
  normalizeNumber = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  },
  options = {},
) {
  const ignoreZeroVolume = Boolean(options?.ignoreZeroVolume);
  const baseHasVolume = Array.isArray(base?.monthly_volumes)
    ? base.monthly_volumes.some((volume) => Number(volume) > 0)
    : false;
  const sourceId = String(base?.item_id || "").trim();
  const matchingRows = (savedDraftRows || []).filter((row) => {
    if (row?.is_removed || row?._removed) return false;
    if (!sourceId || String(row.source_item_id || "").trim() !== sourceId) {
      return false;
    }
    if (ignoreZeroVolume && baseHasVolume) {
      const rowHasVolume = Array.isArray(row.monthly_volumes)
        ? row.monthly_volumes.some((volume) => Number(volume) > 0)
        : false;
      if (!rowHasVolume) return false;
    }
    return true;
  });
  const savedRow =
    matchingRows.find(
      (row) => normalizeNumber(row.unit_price) === normalizeNumber(base.unit_price),
    ) ||
    matchingRows.find(
      (row) =>
        row.source_snapshot?.unit_price !== null &&
        row.source_snapshot?.unit_price !== undefined &&
        normalizeNumber(row.unit_price) ===
          normalizeNumber(row.source_snapshot.unit_price),
    ) ||
    matchingRows[0];
  return { matchingRows, savedRow };
}

export function insertMissingDraftRkasBaseItems(
  draftItems,
  baseItems,
  findBaseItem,
  createDraftItems,
) {
  const merged = appendMissingDraftRkasBaseItems(
    draftItems,
    baseItems,
    findBaseItem,
    createDraftItems,
  );
  if (!merged.addedCount) return merged;

  const normalize = (value) =>
    String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const groupKey = (item) =>
    `${normalize(item?.activity_name)}|${normalize(item?.kode_rekening || item?.account_code || item?.source_snapshot?.account_code)}`;

  const result = merged.items.slice(0, draftItems.length);
  const additions = merged.items.slice(draftItems.length);
  for (const added of additions) {
    const key = groupKey(added);
    const addedPrice = Number(added?.unit_price) || 0;
    let lastGroupIndex = -1;
    let insertIndex = -1;
    for (let i = 0; i < result.length; i += 1) {
      if (groupKey(result[i]) !== key) continue;
      lastGroupIndex = i;
      const existingPrice = Number(result[i]?.unit_price) || 0;
      if (existingPrice > addedPrice && insertIndex === -1) {
        insertIndex = i;
      }
    }
    if (insertIndex !== -1) {
      result.splice(insertIndex, 0, added);
    } else if (lastGroupIndex !== -1) {
      result.splice(lastGroupIndex + 1, 0, added);
    } else {
      result.push(added);
    }
  }
  return { items: result, addedCount: merged.addedCount };
}
