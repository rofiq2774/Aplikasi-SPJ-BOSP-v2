export function parseTanggalToDate(value) {
  if (typeof value !== "string" || !value) return null;

  const isoMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  const localMatch = value.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  const match = isoMatch || localMatch;
  if (!match) return null;

  const [year, month, day] = isoMatch
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : [Number(match[3]), Number(match[2]), Number(match[1])];
  const date = new Date(year, month - 1, day);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}
