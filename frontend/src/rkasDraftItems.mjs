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

export function draftRkasDuplicateKey(item) {
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase();
  const price =
    item.unit_price === null ||
    item.unit_price === undefined ||
    item.unit_price === ""
      ? null
      : Number(item.unit_price);
  return JSON.stringify([
    Boolean(item.has_bku_realization),
    Boolean(item.has_bku_remainder),
    normalize(item.activity_name),
    normalize(item.nama_barang_custom) || normalize(item.nama_barang),
    normalize(item.satuan),
    price,
  ]);
}

export function hasDraftRkasDuplicate(items, candidate, isRemoved) {
  const key = draftRkasDuplicateKey(candidate);
  return items.some(
    (item) =>
      item.master_barang_arkas_id != null &&
      !isRemoved(item) &&
      draftRkasDuplicateKey(item) === key,
  );
}

export function findDraftRkasBaseItemBySourceId(item, baseItems) {
  const sourceItemId = String(item?.source_item_id ?? "").trim();
  if (!sourceItemId) return null;
  const matches = baseItems.filter(
    (base) => String(base.item_id ?? "").trim() === sourceItemId,
  );
  return matches.length === 1 ? matches[0] : null;
}

export function hasDraftRkasPriceChange(draftPrice, sourcePrice) {
  const normalize = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  };
  return normalize(draftPrice) !== normalize(sourcePrice);
}

export function clearLegacyDraftRkasSourceExplanation(
  explanation,
  sourceDescription,
) {
  const savedExplanation = String(explanation ?? "");
  const sourceText = String(sourceDescription ?? "").trim();
  return sourceText && savedExplanation.trim() === sourceText
    ? ""
    : savedExplanation;
}

export function reconcileDeletedDraftRkasItemsAfterSync(items, findBaseItem) {
  let reactivatedCount = 0;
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
    const { item, base, wasRemoved } = resolved;
    if (duplicateActiveRows.has(resolved)) {
      removedCount += 1;
      continue;
    }
    if (!wasRemoved) {
      updatedItems.push(item);
      continue;
    }
    if (!base) {
      removedCount += 1;
      continue;
    }
    if (base.has_bku_realization || base.has_bku_remainder) {
      updatedItems.push(item);
      continue;
    }
    if (representedBaseItems.has(base)) {
      removedCount += 1;
      continue;
    }

    representedBaseItems.add(base);
    reactivatedCount += 1;
    updatedItems.push({
      ...item,
      _base_item: base,
      _removed: false,
      is_removed: false,
      monthly_volumes: [...base.monthly_volumes],
    });
  }

  return { items: updatedItems, reactivatedCount, removedCount };
}

export function buildDraftRkasExcelRows(items, isRemoved) {
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return items
    .filter((item) =>
      item?.master_barang_arkas_id &&
      !isRemoved(item),
    )
    .map((item) => {
      const unitPrice = Number(item.unit_price) || 0;
      const volumes = Array.isArray(item.monthly_volumes)
        ? item.monthly_volumes
        : [];
      const totalVolume = volumes.reduce(
        (total, volume) => total + (Number(volume) || 0),
        0,
      );
      const row = {
        "Nama Kegiatan": item.activity_name || "",
        "Penjelasan Kegiatan": item.explanation || "",
        "Kode Rekening": item.kode_rekening || "",
        "Nama Barang/Jasa sesuai ARKAS": item.nama_barang || "",
        "Nama Barang/Jasa Custom": item.nama_barang_custom || "",
      };
      months.forEach((month, index) => {
        row[`Volume ${month}`] = Number(volumes[index]) || 0;
      });
      row.Satuan = item.satuan || "";
      row["Harga Satuan"] = unitPrice;
      row.Harga = totalVolume * unitPrice;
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
