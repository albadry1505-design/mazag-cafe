export function formatCurrency(
  amount: number,
  currency = 'EGP',
  fractionDigits = 2,
  locale = 'ar-EG',
): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-US', {
      style: 'currency',
      currency: currency || 'EGP',
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(safeAmount);
  } catch {
    return `${safeAmount.toFixed(fractionDigits)} ${currency}`;
  }
}

export function formatDateTime(iso: string | null | undefined, timezone = 'Africa/Cairo', lang = 'ar'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
    timeZone: timezone || 'Africa/Cairo',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatTimeOnly(iso: string | null | undefined, timezone = 'Africa/Cairo', lang = 'ar'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
    timeZone: timezone || 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function minorFactorForDigits(fractionDigits = 2): number {
  return 10 ** Math.max(0, Math.min(4, fractionDigits));
}

export interface PaymentLine {
  method: string;
  amount: number;
}

export function parsePaymentDetails(raw: unknown): PaymentLine[] {
  if (!raw) return [];
  const parsed = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  return list
    .map((entry: Record<string, unknown>) => ({
      method: String(entry?.method || 'cash').trim() || 'cash',
      amount: Number(entry?.amount || 0),
    }))
    .filter((entry) => Number.isFinite(entry.amount) && entry.amount > 0);
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const escape = (cell: string | number | null | undefined) => {
    const str = cell === null || cell === undefined ? '' : String(cell);
    const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = [
    headers.map(escape).join(','),
    ...rows.map((row) => row.map(escape).join(',')),
  ];
  const bom = '\uFEFF';
  const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
