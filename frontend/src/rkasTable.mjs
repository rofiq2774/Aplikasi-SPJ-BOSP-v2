export function getDraftRkasColumnValue(item, columnIndex, getAmount) {
  if (columnIndex === 0) return item.activity_name;
  if (columnIndex === 1) return item.explanation;
  if (columnIndex === 2) return item.kode_rekening;
  if (columnIndex === 3) return item.nama_barang_custom || item.nama_barang;
  if (columnIndex >= 4 && columnIndex <= 15) {
    return item.monthly_volumes?.[columnIndex - 4];
  }
  if (columnIndex === 16) return item.satuan;
  if (columnIndex === 17) return item.unit_price;
  if (columnIndex === 18) return getAmount(item);
  return "";
}

export function draftRkasFilterKey(value) {
  return value === null || value === undefined || value === ""
    ? ""
    : String(value);
}

function normalizeDraftRkasSearchText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("id-ID")
    .trim()
    .replace(/\s+/g, " ");
}

export function matchesDraftRkasSearch(searchText, values) {
  const query = normalizeDraftRkasSearchText(searchText);
  if (!query) return true;
  const searchableText = values
    .map(normalizeDraftRkasSearchText)
    .join(" ");
  return query.split(" ").every((keyword) => searchableText.includes(keyword));
}

export function getDraftRkasSearchPriority(searchText, values) {
  const query = normalizeDraftRkasSearchText(searchText);
  if (!query) return 0;
  const normalizedValues = values.map(normalizeDraftRkasSearchText);
  const searchableText = normalizedValues.join(" ");
  if (!query.split(" ").every((keyword) => searchableText.includes(keyword))) {
    return Number.POSITIVE_INFINITY;
  }
  if (normalizedValues.some((value) => value === query)) return 0;
  if (normalizedValues.some((value) => value.startsWith(query))) return 1;
  if (normalizedValues.some((value) => value.includes(query))) return 2;
  return 3;
}

export function filterDraftRkasItems(items, filters, getAmount) {
  return items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) =>
      Object.entries(filters).every(([column, selectedValues]) =>
        selectedValues.includes(
          draftRkasFilterKey(
            getDraftRkasColumnValue(item, Number(column), getAmount),
          ),
        ),
      ),
    );
}

export function getDraftRkasMenuPosition(
  triggerRect,
  menuSize,
  viewportSize,
) {
  const margin = 8;
  const leftLimit = Math.max(
    margin,
    viewportSize.width - menuSize.width - margin,
  );
  const preferredLeft = triggerRect.right - menuSize.width;
  const left =
    preferredLeft >= margin
      ? Math.min(preferredLeft, leftLimit)
      : Math.max(margin, Math.min(triggerRect.left, leftLimit));
  const preferredTop = triggerRect.bottom + 3;
  const topLimit = Math.max(
    margin,
    viewportSize.height - menuSize.height - margin,
  );
  const top =
    preferredTop + menuSize.height <= viewportSize.height - margin
      ? preferredTop
      : triggerRect.top - menuSize.height - 3 >= margin
        ? triggerRect.top - menuSize.height - 3
        : topLimit;
  return { left, top };
}

export function sortDraftRkasItems(items, sort, getAmount) {
  const entries = items.map((item, index) => ({ item, index }));
  if (!sort) return entries;

  const { columnIndex, direction } = sort;
  const descending = direction === "desc";
  const numericColumn =
    (columnIndex >= 4 && columnIndex <= 15) ||
    columnIndex === 17 ||
    columnIndex === 18;

  return entries.sort((first, second) => {
    const firstValue = getDraftRkasColumnValue(
      first.item,
      columnIndex,
      getAmount,
    );
    const secondValue = getDraftRkasColumnValue(
      second.item,
      columnIndex,
      getAmount,
    );
    const comparison = numericColumn
      ? (Number(firstValue) || 0) - (Number(secondValue) || 0)
      : String(firstValue ?? "").localeCompare(
          String(secondValue ?? ""),
          "id-ID",
          { numeric: true, sensitivity: "base" },
        );
    return (descending ? -comparison : comparison) || first.index - second.index;
  });
}
