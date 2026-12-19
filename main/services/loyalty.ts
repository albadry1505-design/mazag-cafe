import type Database from 'better-sqlite3';
import Decimal from 'decimal.js';

export interface LoyaltyLedgerBalanceRow {
  customer_id: string | number;
  type: string;
  amount: number;
  expires_at: string | null;
  created_at: string | null;
}

/** Parses SQLite datetime ('YYYY-MM-DD HH:MM:SS') or ISO timestamps into UTC milliseconds. */
export function parseLedgerTimestampMs(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Computes canonical customer wallet/loyalty balance from ledger rows using Decimal arithmetic.
 * Per v21 non-expiring loyalty policy, legacy `expires_at` timestamps are ignored everywhere so
 * checkout, receipts, customer list, orders, and WhatsApp all report the identical balance.
 */
export function computeWalletBalanceFromRows(rows: LoyaltyLedgerBalanceRow[]): number {
  if (rows.length === 0) return 0;

  let credits = new Decimal(0);
  let debits = new Decimal(0);

  for (const row of rows) {
    const amountDec = new Decimal(Number(row.amount) || 0);
    if (amountDec.lte(0)) continue;
    if (row.type === 'credit') {
      credits = credits.plus(amountDec);
    } else if (row.type === 'debit') {
      debits = debits.plus(amountDec);
    }
  }

  return Decimal.max(0, credits.minus(debits)).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber();
}

/**
 * Returns the canonical wallet balance for a single customer across all routes, receipts, and payment checks.
 */
export function computeCustomerWalletBalance(
  db: Database.Database,
  customerId: string | number | null | undefined,
): number {
  if (customerId === null || customerId === undefined || customerId === '') return 0;
  const rows = db
    .prepare(
      `SELECT customer_id, type, amount, expires_at, created_at
       FROM loyalty_ledger
       WHERE customer_id = ? AND type IN ('credit', 'debit')`,
    )
    .all(customerId) as LoyaltyLedgerBalanceRow[];

  return computeWalletBalanceFromRows(rows);
}

/**
 * Batch-computes canonical wallet balances keyed by String(customer_id).
 */
export function computeCustomerWalletBalancesMap(
  db: Database.Database,
  customerIds?: Array<string | number>,
): Map<string, number> {
  const result = new Map<string, number>();
  let rows: LoyaltyLedgerBalanceRow[];

  if (customerIds !== undefined) {
    const uniqueIds = Array.from(
      new Set(customerIds.filter((id) => id !== null && id !== undefined && id !== '')),
    );
    if (uniqueIds.length === 0) return result;
    const placeholders = uniqueIds.map(() => '?').join(',');
    rows = db
      .prepare(
        `SELECT customer_id, type, amount, expires_at, created_at
         FROM loyalty_ledger
         WHERE customer_id IN (${placeholders}) AND type IN ('credit', 'debit')`,
      )
      .all(...uniqueIds) as LoyaltyLedgerBalanceRow[];
  } else {
    rows = db
      .prepare(
        `SELECT customer_id, type, amount, expires_at, created_at
         FROM loyalty_ledger
         WHERE type IN ('credit', 'debit')`,
      )
      .all() as LoyaltyLedgerBalanceRow[];
  }

  const byCustomer = new Map<string, LoyaltyLedgerBalanceRow[]>();
  for (const row of rows) {
    const key = String(row.customer_id);
    const list = byCustomer.get(key);
    if (list) list.push(row);
    else byCustomer.set(key, [row]);
  }

  for (const [key, customerRows] of byCustomer.entries()) {
    result.set(key, computeWalletBalanceFromRows(customerRows));
  }

  return result;
}
