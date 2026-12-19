import type { CurrencyUnitAdapter } from '@/lib/countries';

/**
 * Normalizes Arabic-Indic (`٠-٩`), Eastern Arabic/Persian (`۰-۹`), and Arabic decimal (`٫`) /
 * grouping (`٬`) separators into standard ASCII decimal text before numeric parsing.
 */
export function normalizeArabicDigits(raw: string): string {
  return raw
    .trim()
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/\u066B/g, '.')
    .replace(/[\u066C\s]/g, '');
}

/**
 * Single home for display-amount → integer-cents conversion (issue #279).
 * The adapter's `toStored` returns MAJOR units (Rial for IRR/Toman — the
 * adapter folds the Toman-to-Rial ratio itself), so multiplying by the
 * storage minor factor gives integer cents. Empty/invalid/negative →
 * null so callers can gate submit instead of sending a misleading 0.
 * Consumed by useCashClose (day close) and useCashSession (shifts) —
 * money conversion must not drift between the two flows.
 */
export function displayAmountToCents(
  raw: string,
  unitAdapter: Pick<CurrencyUnitAdapter, 'toStored'>,
  minorFactor: number,
): number | null {
  const normalized = normalizeArabicDigits(raw);
  if (normalized === '') return null;
  const n = Number(normalized);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(unitAdapter.toStored(n) * minorFactor);
}

/**
 * Divides an integer minor-unit total into `count` equal shares without
 * creating or dropping a minor unit: the first `remainder` shares carry one
 * extra unit, so 100.00 over 3 is 33.34 + 33.33 + 33.33 and 100 JPY over 3 is
 * 34 + 33 + 33. The caller owns precision, passing minor units for the
 * tenant's stored currency.
 */
export function allocateEqualShares(totalMinor: number, count: number): number[] {
  const quotient = Math.floor(totalMinor / count);
  const remainder = totalMinor % count;
  return Array.from({ length: count }, (_, index) => (index < remainder ? quotient + 1 : quotient));
}
