/**
 * Aggregates all cash shifts (`cash_sessions` + linked `cash_closures`) for a
 * single tenant business day (`YYYY-MM-DD`).
 *
 * Closed shifts read their immutable `scope='session'` closure snapshot; open
 * shifts evaluate live totals via the shared session aggregation pipeline so
 * day X-reports, day Z-reports, and exports all present a single, consistent
 * shift-by-shift breakdown alongside the day's grand totals.
 */
import { getDatabase, now } from '../db';
import { sessionBusinessDate } from './cash-day-close-guards';

export interface DayShiftPaymentMethod {
  method: string;
  count: number;
  total_cents: number;
}

export interface DayShiftStaffSale {
  user_id: string;
  name: string;
  role: string;
  revenue_cents: number;
  orderCount: number;
}

export interface DayShiftDetail {
  id: number;
  shift_number: number;
  status: 'open' | 'closed';
  business_date: string;
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  closed_by: string | null;
  closed_by_name: string | null;
  closed_at: string | null;
  closure_id: number | null;
  z_number: number | null;
  opening_float_cents: number;
  expected_cash_cents: number;
  counted_cash_cents: number | null;
  variance_cents: number | null;
  gross_collected_cents: number;
  refunded_cents: number;
  net_collected_cents: number;
  bill_count: number;
  refund_count: number;
  pay_in_cents: number;
  pay_out_cents: number;
  safe_drop_cents: number;
  payment_methods: DayShiftPaymentMethod[];
  staff_sales: DayShiftStaffSale[];
  notes: string | null;
}

export interface DayShiftsSummary {
  total_shifts: number;
  open_shifts: number;
  closed_shifts: number;
  total_opening_float_cents: number;
  total_gross_collected_cents: number;
  total_refunded_cents: number;
  total_net_collected_cents: number;
  total_bill_count: number;
  total_refund_count: number;
  total_pay_in_cents: number;
  total_pay_out_cents: number;
  total_safe_drop_cents: number;
  /** Expected cash summed across all shifts (open live estimates + closed snapshots). */
  total_expected_cash_cents: number;
  /** Expected cash summed across closed shifts only (reconciles with total_counted_cash_cents and total_variance_cents). */
  total_closed_expected_cash_cents: number;
  total_counted_cash_cents: number;
  total_variance_cents: number;
}

export function summarizeDayShifts(shifts: DayShiftDetail[]): DayShiftsSummary {
  return shifts.reduce<DayShiftsSummary>(
    (acc, shift) => {
      acc.total_shifts += 1;
      if (shift.status === 'open') acc.open_shifts += 1;
      else acc.closed_shifts += 1;
      acc.total_opening_float_cents += shift.opening_float_cents;
      acc.total_gross_collected_cents += shift.gross_collected_cents;
      acc.total_refunded_cents += shift.refunded_cents;
      acc.total_net_collected_cents += shift.net_collected_cents;
      acc.total_bill_count += shift.bill_count;
      acc.total_refund_count += shift.refund_count;
      acc.total_pay_in_cents += shift.pay_in_cents;
      acc.total_pay_out_cents += shift.pay_out_cents;
      acc.total_safe_drop_cents += shift.safe_drop_cents;
      acc.total_expected_cash_cents += shift.expected_cash_cents;
      if (shift.status === 'closed') {
        acc.total_closed_expected_cash_cents += shift.expected_cash_cents;
      }
      if (shift.counted_cash_cents !== null) {
        acc.total_counted_cash_cents += shift.counted_cash_cents;
      }
      if (shift.variance_cents !== null) {
        acc.total_variance_cents += shift.variance_cents;
      }
      return acc;
    },
    {
      total_shifts: 0,
      open_shifts: 0,
      closed_shifts: 0,
      total_opening_float_cents: 0,
      total_gross_collected_cents: 0,
      total_refunded_cents: 0,
      total_net_collected_cents: 0,
      total_bill_count: 0,
      total_refund_count: 0,
      total_pay_in_cents: 0,
      total_pay_out_cents: 0,
      total_safe_drop_cents: 0,
      total_expected_cash_cents: 0,
      total_closed_expected_cash_cents: 0,
      total_counted_cash_cents: 0,
      total_variance_cents: 0,
    },
  );
}

export interface DayShiftsReport {
  shifts: DayShiftDetail[];
  summary: DayShiftsSummary;
}

interface JoinedSessionRow {
  id: number;
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  opening_float_cents: number;
  status: 'open' | 'closed';
  closed_at: string | null;
  closed_by: string | null;
  closed_by_name: string | null;
  closure_id: number | null;
  closure_business_date: string | null;
  z_number: number | null;
  closure_opening_float_cents: number | null;
  expected_cash_cents: number | null;
  counted_cash_cents: number | null;
  variance_cents: number | null;
  gross_collected_cents: number | null;
  refunded_cents: number | null;
  net_collected_cents: number | null;
  bill_count: number | null;
  refund_count: number | null;
  pay_in_cents: number | null;
  pay_out_cents: number | null;
  safe_drop_cents: number | null;
  payment_methods_json: string | null;
  staff_sales_json: string | null;
  notes: string | null;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function addUtcDays(businessDate: string, deltaDays: number): string {
  const dt = new Date(`${businessDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return `${dt.toISOString().slice(0, 10)} 00:00:00`;
}

export function getDayShiftsReport(
  db: ReturnType<typeof getDatabase>,
  businessDate: string,
  options?: { userIdFilter?: string | null },
): DayShiftsReport {
  // Generous UTC window (±2 days) catches every shift whose tenant-local
  // business date could match `businessDate` regardless of timezone or cutoff,
  // plus any session whose linked closure already carries `business_date`.
  const windowStart = addUtcDays(businessDate, -2);
  const windowEnd = addUtcDays(businessDate, 3);

  const candidates = db
    .prepare(
      `
      SELECT
        cs.id,
        cs.opened_by,
        cs.opened_by_name,
        cs.opened_at,
        cs.opening_float_cents,
        cs.status,
        cs.closed_at,
        cs.closed_by,
        closer.name AS closed_by_name,
        cs.closure_id,
        cc.business_date AS closure_business_date,
        cc.z_number,
        cc.opening_float_cents AS closure_opening_float_cents,
        cc.expected_cash_cents,
        cc.counted_cash_cents,
        cc.variance_cents,
        cc.gross_collected_cents,
        cc.refunded_cents,
        cc.net_collected_cents,
        cc.bill_count,
        cc.refund_count,
        cc.pay_in_cents,
        cc.pay_out_cents,
        cc.safe_drop_cents,
        cc.payment_methods_json,
        cc.staff_sales_json,
        cc.notes
      FROM cash_sessions cs
      LEFT JOIN cash_closures cc ON cc.id = cs.closure_id AND cc.scope = 'session'
      LEFT JOIN users closer ON closer.id = cs.closed_by
      WHERE cc.business_date = ?
         OR (cs.opened_at >= ? AND cs.opened_at < ?)
         OR cs.status = 'open'
      ORDER BY cs.opened_at ASC, cs.id ASC
    `,
    )
    .all(businessDate, windowStart, windowEnd) as JoinedSessionRow[];

  const normalizedFilter =
    typeof options?.userIdFilter === 'string' && options.userIdFilter.trim() !== ''
      ? options.userIdFilter.trim()
      : null;

  const matching = candidates.filter((row) => {
    if (normalizedFilter && String(row.opened_by) !== normalizedFilter) return false;
    const effectiveDate = row.closure_business_date || sessionBusinessDate(db, row);
    return effectiveDate === businessDate;
  });

  const asOf = now();
  let lazyLiveHelpers: {
    computeSessionAggregates: typeof import('../routes/cash-closures').computeSessionAggregates;
    sessionExpectedCash: typeof import('../routes/cash-closures').sessionExpectedCash;
  } | null = null;

  const getLiveHelpers = () => {
    if (!lazyLiveHelpers) {
      // Lazy require breaks the route<->service module cycle while keeping
      // a single source of truth for live session math.
      const mod = require('../routes/cash-closures') as typeof import('../routes/cash-closures');
      lazyLiveHelpers = {
        computeSessionAggregates: mod.computeSessionAggregates,
        sessionExpectedCash: mod.sessionExpectedCash,
      };
    }
    return lazyLiveHelpers;
  };

  const shifts: DayShiftDetail[] = matching.map((row, index) => {
    const hasClosedSnapshot =
      row.status === 'closed' && row.closure_id !== null && row.z_number !== null;

    if (hasClosedSnapshot) {
      return {
        id: Number(row.id),
        shift_number: index + 1,
        status: 'closed',
        business_date: row.closure_business_date || businessDate,
        opened_by: String(row.opened_by),
        opened_by_name: String(row.opened_by_name || row.opened_by),
        opened_at: String(row.opened_at),
        closed_by: row.closed_by ? String(row.closed_by) : null,
        closed_by_name: row.closed_by_name ? String(row.closed_by_name) : row.closed_by,
        closed_at: row.closed_at ? String(row.closed_at) : null,
        closure_id: Number(row.closure_id),
        z_number: Number(row.z_number),
        opening_float_cents: Number(
          row.closure_opening_float_cents ?? row.opening_float_cents ?? 0,
        ),
        expected_cash_cents: Number(row.expected_cash_cents ?? 0),
        counted_cash_cents: Number(row.counted_cash_cents ?? 0),
        variance_cents: Number(row.variance_cents ?? 0),
        gross_collected_cents: Number(row.gross_collected_cents ?? 0),
        refunded_cents: Number(row.refunded_cents ?? 0),
        net_collected_cents: Number(row.net_collected_cents ?? 0),
        bill_count: Number(row.bill_count ?? 0),
        refund_count: Number(row.refund_count ?? 0),
        pay_in_cents: Number(row.pay_in_cents ?? 0),
        pay_out_cents: Number(row.pay_out_cents ?? 0),
        safe_drop_cents: Number(row.safe_drop_cents ?? 0),
        payment_methods: parseJsonArray<DayShiftPaymentMethod>(row.payment_methods_json),
        staff_sales: parseJsonArray<DayShiftStaffSale>(row.staff_sales_json),
        notes: row.notes ?? null,
      };
    }

    const { computeSessionAggregates, sessionExpectedCash } = getLiveHelpers();
    const sessionEnd = row.closed_at || asOf;
    const aggregates = computeSessionAggregates(
      db,
      {
        id: Number(row.id),
        opened_at: String(row.opened_at),
        opening_float_cents: Number(row.opening_float_cents ?? 0),
      },
      sessionEnd,
    );
    const expectedCashCents = sessionExpectedCash(
      db,
      {
        id: Number(row.id),
        opened_at: String(row.opened_at),
        opening_float_cents: Number(row.opening_float_cents ?? 0),
      },
      sessionEnd,
      aggregates.cashMovements,
    );

    return {
      id: Number(row.id),
      shift_number: index + 1,
      status: row.status,
      business_date: businessDate,
      opened_by: String(row.opened_by),
      opened_by_name: String(row.opened_by_name || row.opened_by),
      opened_at: String(row.opened_at),
      closed_by: row.closed_by ? String(row.closed_by) : null,
      closed_by_name: row.closed_by_name ? String(row.closed_by_name) : row.closed_by,
      closed_at: row.closed_at ? String(row.closed_at) : null,
      closure_id: row.closure_id != null ? Number(row.closure_id) : null,
      z_number: null,
      opening_float_cents: Number(row.opening_float_cents ?? 0),
      expected_cash_cents: expectedCashCents,
      counted_cash_cents: null,
      variance_cents: null,
      gross_collected_cents: aggregates.grossCollectedCents,
      refunded_cents: aggregates.refundedCents,
      net_collected_cents: aggregates.netCollectedCents,
      bill_count: aggregates.billCount,
      refund_count: aggregates.refundCount,
      pay_in_cents: aggregates.payInCents,
      pay_out_cents: aggregates.payOutCents,
      safe_drop_cents: aggregates.safeDropCents,
      payment_methods: aggregates.paymentMethods,
      staff_sales: aggregates.staffSales,
      notes: row.notes ?? null,
    };
  });

  const summary = summarizeDayShifts(shifts);

  return { shifts, summary };
}
