const naturalLooseCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
  ignorePunctuation: true,
});

const naturalStrictCollator = new Intl.Collator(undefined, {
  numeric: true,
});

function normalizeDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

/**
 * Natural, case-insensitive comparison for customer-facing labels such as
 * table names (`T1, T2, ..., T10`, `t1` vs `T2`, `T 2` vs `T3`, `طاولة ١` vs `طاولة ١٠`)
 * and floor labels (`Floor 1, Floor 2, Floor 10`).
 */
export function compareTableLabels(a: string | number | null | undefined, b: string | number | null | undefined): number {
  const left = String(a ?? '').trim();
  const right = String(b ?? '').trim();

  const normalizedCmp = naturalLooseCollator.compare(
    normalizeDigits(left),
    normalizeDigits(right),
  );
  if (normalizedCmp !== 0) return normalizedCmp;

  const strictCmp = naturalStrictCollator.compare(left, right);
  if (strictCmp !== 0) return strictCmp;

  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export interface SortableTableLike {
  id?: string | number | null;
  number?: string | number | null;
  name?: string | number | null;
}

export function compareTables(a: SortableTableLike, b: SortableTableLike): number {
  const labelCmp = compareTableLabels(a.number ?? a.name, b.number ?? b.name);
  if (labelCmp !== 0) return labelCmp;

  const leftId = String(a.id ?? '');
  const rightId = String(b.id ?? '');
  if (leftId < rightId) return -1;
  if (leftId > rightId) return 1;
  return 0;
}

export function sortTablesNaturally<T extends SortableTableLike>(tables: readonly T[]): T[] {
  return [...tables].sort(compareTables);
}
