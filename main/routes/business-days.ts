/**
 * Manual Business Day Open/Close lifecycle.
 *
 * Independent of calendar dates: an operator explicitly opens a business day
 * ("فتح يوم جديد"), runs any number of shifts inside it, and explicitly closes
 * the business day ("إغلاق اليوم") — even across midnight or multiple times
 * on the same calendar date.
 */
import { Router, Request, Response } from 'express';
import {
  getDatabase,
  localDateInTimezone,
  nextZNumber,
  now,
  parseDbTimestamp,
  tenantBusinessDayStartTime,
  withTxn,
} from '../db';
import { requirePermission } from '../services/authorization';
import { shiftUnpaidBillsInWindow } from '../services/cash-day-close-guards';
import { listOpenSessions } from '../services/shift-session-gate';
import {
  summarizeDayShifts,
  type DayShiftDetail,
  type DayShiftPaymentMethod,
  type DayShiftStaffSale,
  type DayShiftsReport,
} from '../services/day-shifts-summary';
import {
  computePeriodAggregates,
  computeSessionAggregates,
  expectedCashFromAggregates,
  sessionExpectedCash,
  tenantTimezone,
} from './cash-closures';
import type { AuthedRequest } from './cash-sessions';

const router = Router();

export interface BusinessDayRow {
  id: number;
  day_number: number;
  status: 'open' | 'closed';
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  opening_float_cents: number;
  closed_by: string | null;
  closed_by_name: string | null;
  closed_at: string | null;
  closure_id: number | null;
  notes: string | null;
}

function httpError(message: string, statusCode: number, diagnosticCode?: string): Error {
  return Object.assign(new Error(message), {
    statusCode,
    ...(diagnosticCode ? { diagnosticCode } : {}),
  });
}

function errorStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return 500;
  return typeof (error as { statusCode?: unknown }).statusCode === 'number'
    ? (error as { statusCode: number }).statusCode || 500
    : 500;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message || fallback;
  return fallback;
}

function validateCents(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0) {
    throw httpError(`${field} must be an integer >= 0`, 400, `${field}_invalid`);
  }
  return raw;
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

export function getOpenBusinessDay(db: ReturnType<typeof getDatabase>): BusinessDayRow | undefined {
  return db
    .prepare(`SELECT * FROM business_days WHERE status = 'open' ORDER BY id DESC LIMIT 1`)
    .get() as BusinessDayRow | undefined;
}

function addOneSecondSqlTimestamp(ts: string): string {
  const ms = parseDbTimestamp(ts).getTime();
  if (!Number.isFinite(ms)) return ts;
  return new Date(ms + 1000).toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function listDrawerMovementsForWindow(
  db: ReturnType<typeof getDatabase>,
  start: string,
  end: string,
  businessDayId?: number,
) {
  if (businessDayId !== undefined) {
    return db
      .prepare(
        `
        SELECT m.*, created_user.name AS created_by_name, voided_user.name AS voided_by_name
        FROM cash_drawer_movements m
        LEFT JOIN cash_sessions cs ON cs.id = m.cash_session_id
        LEFT JOIN users created_user ON created_user.id = m.created_by
        LEFT JOIN users voided_user ON voided_user.id = m.voided_by
        WHERE m.voided_at IS NULL
          AND (
            cs.business_day_id = ?
            OR (cs.business_day_id IS NULL AND m.created_at >= ? AND m.created_at <= ?)
          )
        ORDER BY m.created_at DESC, m.id DESC
      `,
      )
      .all(businessDayId, start, end) as any[];
  }
  return db
    .prepare(
      `
      SELECT m.*, created_user.name AS created_by_name, voided_user.name AS voided_by_name
      FROM cash_drawer_movements m
      LEFT JOIN users created_user ON created_user.id = m.created_by
      LEFT JOIN users voided_user ON voided_user.id = m.voided_by
      WHERE m.voided_at IS NULL
        AND m.created_at >= ? AND m.created_at <= ?
      ORDER BY m.created_at DESC, m.id DESC
    `,
    )
    .all(start, end) as any[];
}

function getShiftsForBusinessDay(
  db: ReturnType<typeof getDatabase>,
  day: BusinessDayRow,
  asOf: string,
): DayShiftsReport {
  const rows = db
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
      WHERE cs.business_day_id = ?
      ORDER BY cs.opened_at ASC, cs.id ASC
    `,
    )
    .all(day.id) as any[];

  const fallbackBusinessDate = localDateInTimezone(
    parseDbTimestamp(day.opened_at),
    tenantTimezone(),
    tenantBusinessDayStartTime(db),
  );

  const shifts: DayShiftDetail[] = rows.map((row, index) => {
    const hasClosedSnapshot =
      row.status === 'closed' && row.closure_id !== null && row.z_number !== null;

    if (hasClosedSnapshot) {
      return {
        id: Number(row.id),
        shift_number: index + 1,
        status: 'closed',
        business_date: row.closure_business_date || fallbackBusinessDate,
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
      business_date: fallbackBusinessDate,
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

function buildBusinessDayPayload(db: ReturnType<typeof getDatabase>, day: BusinessDayRow) {
  const asOf = day.closed_at || now();
  const shiftsReport = getShiftsForBusinessDay(db, day, asOf);
  const openSessions = listOpenSessions(db);

  if (day.status === 'closed' && day.closure_id !== null) {
    const closure = db
      .prepare(`SELECT * FROM cash_closures WHERE id = ?`)
      .get(day.closure_id) as any;
    const closerRow = closure
      ? (db.prepare(`SELECT name FROM users WHERE id = ?`).get(closure.closed_by) as
          | { name: string }
          | undefined)
      : undefined;
    const zReport = closure
      ? {
          id: closure.id,
          scope: closure.scope,
          business_date: closure.business_date,
          period_start: closure.period_start,
          period_end: closure.period_end,
          opening_float_cents: closure.opening_float_cents,
          expected_cash_cents: closure.expected_cash_cents,
          counted_cash_cents: closure.counted_cash_cents,
          variance_cents: closure.variance_cents,
          gross_collected_cents: closure.gross_collected_cents,
          refunded_cents: closure.refunded_cents,
          net_collected_cents: closure.net_collected_cents,
          bill_count: closure.bill_count,
          refund_count: closure.refund_count,
          payment_methods: parseJsonArray(closure.payment_methods_json),
          staff_sales: parseJsonArray(closure.staff_sales_json),
          tax_components: parseJsonArray(closure.tax_components_json),
          pay_in_cents: closure.pay_in_cents,
          pay_out_cents: closure.pay_out_cents,
          safe_drop_cents: closure.safe_drop_cents,
          cash_movements: parseJsonArray(closure.cash_movements_json),
          z_number: closure.z_number,
          closed_by: closure.closed_by,
          closed_by_name: closerRow?.name ?? day.closed_by_name ?? closure.closed_by,
          notes: closure.notes,
          created_at: closure.created_at,
        }
      : null;

    return {
      ...day,
      zReport,
      dayShifts: shiftsReport.shifts,
      dayShiftsSummary: shiftsReport.summary,
      openShifts: [],
      unpaidOrders: null,
    };
  }

  const movements = listDrawerMovementsForWindow(db, day.opened_at, asOf, day.id);
  const queryEnd = asOf <= day.opened_at ? addOneSecondSqlTimestamp(asOf) : asOf;
  const openingFloatOverride =
    Number(day.opening_float_cents || 0) > 0 ? Number(day.opening_float_cents) : null;
  const aggregates = computePeriodAggregates(
    db,
    day.opened_at,
    queryEnd,
    movements,
    openingFloatOverride,
  );
  const expectedCashCents = expectedCashFromAggregates(aggregates);
  const unpaidOrders = shiftUnpaidBillsInWindow(db, day.opened_at, asOf);

  return {
    ...day,
    live: {
      period_start: day.opened_at,
      period_end: asOf,
      opening_float_cents: aggregates.openingFloatCents,
      expected_cash_cents: expectedCashCents,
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
      tax_components: aggregates.taxComponents,
    },
    zReport: null,
    dayShifts: shiftsReport.shifts,
    dayShiftsSummary: shiftsReport.summary,
    openShifts: openSessions.map((s) => ({
      id: s.id,
      opened_by: s.opened_by,
      opened_by_name: s.opened_by_name,
      opened_at: s.opened_at,
    })),
    unpaidOrders,
  };
}

router.get('/current', requirePermission('cash.shifts.view'), (_req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const openDay = getOpenBusinessDay(db);
    const latestClosed = db
      .prepare(`SELECT * FROM business_days WHERE status = 'closed' ORDER BY id DESC LIMIT 1`)
      .get() as BusinessDayRow | undefined;
    res.json({
      day: openDay ? buildBusinessDayPayload(db, openDay) : null,
      latest_closed_day: latestClosed ? buildBusinessDayPayload(db, latestClosed) : null,
    });
  } catch (error: unknown) {
    res.locals.postHogError = error;
    const status = errorStatus(error);
    res.status(status).json({ error: errorMessage(error, 'Failed to load current business day') });
  }
});

router.get('/', requirePermission('reports.view'), (_req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const rows = db
      .prepare(
        `
        SELECT
          bd.*,
          cc.z_number,
          cc.gross_collected_cents,
          cc.refunded_cents,
          cc.net_collected_cents,
          cc.bill_count,
          cc.expected_cash_cents,
          cc.counted_cash_cents,
          cc.variance_cents,
          (SELECT COUNT(*) FROM cash_sessions cs WHERE cs.business_day_id = bd.id) AS shift_count
        FROM business_days bd
        LEFT JOIN cash_closures cc ON cc.id = bd.closure_id
        ORDER BY bd.id DESC
        LIMIT 30
      `,
      )
      .all();
    res.json({ days: rows });
  } catch (error: unknown) {
    res.locals.postHogError = error;
    const status = errorStatus(error);
    res.status(status).json({ error: errorMessage(error, 'Failed to list business days') });
  }
});

router.get('/:id', requirePermission('reports.view'), (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw httpError('Invalid business day id', 400);
    }
    const db = getDatabase();
    const day = db.prepare(`SELECT * FROM business_days WHERE id = ?`).get(id) as
      | BusinessDayRow
      | undefined;
    if (!day) throw httpError('Business day not found', 404);
    res.json({ day: buildBusinessDayPayload(db, day) });
  } catch (error: unknown) {
    res.locals.postHogError = error;
    const status = errorStatus(error);
    res.status(status).json({ error: errorMessage(error, 'Failed to load business day') });
  }
});

router.post('/open', requirePermission('cash.day-close'), (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const openingFloatCents = validateCents(body.opening_float_cents ?? 0, 'opening_float_cents');
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null;
    const openedBy = String((req as AuthedRequest).user?.userId || '');
    if (!openedBy) throw httpError('Authentication required', 401);

    const db = getDatabase();
    const userRow = db.prepare(`SELECT name FROM users WHERE id = ?`).get(openedBy) as
      | { name: string }
      | undefined;

    const created = withTxn(() => {
      const existing = getOpenBusinessDay(db);
      if (existing) {
        throw httpError(
          `Business day #${existing.day_number} is already open`,
          409,
          'business_day_already_open',
        );
      }
      const nextNumRow = db
        .prepare(`SELECT COALESCE(MAX(day_number), 0) + 1 AS next_num FROM business_days`)
        .get() as { next_num: number };
      const openedAt = now();
      const insert = db
        .prepare(
          `
          INSERT INTO business_days (
            day_number, status, opened_by, opened_by_name, opened_at, opening_float_cents, notes
          ) VALUES (?, 'open', ?, ?, ?, ?, ?)
        `,
        )
        .run(
          Number(nextNumRow.next_num),
          openedBy,
          userRow?.name ?? openedBy,
          openedAt,
          openingFloatCents,
          notes,
        );
      const dayId = Number(insert.lastInsertRowid);
      return db.prepare(`SELECT * FROM business_days WHERE id = ?`).get(dayId) as BusinessDayRow;
    });

    res.status(201).json({ day: buildBusinessDayPayload(db, created) });
  } catch (error: unknown) {
    res.locals.postHogError = error;
    const status = errorStatus(error);
    res.status(status).json({
      error: errorMessage(error, 'Failed to open business day'),
      ...(typeof error === 'object' && error !== null && 'diagnosticCode' in error
        ? { display_code: String((error as { diagnosticCode: unknown }).diagnosticCode) }
        : {}),
    });
  }
});

router.post('/:id/close', requirePermission('cash.day-close'), (req: Request, res: Response) => {
  try {
    const dayId = Number(req.params.id);
    if (!Number.isInteger(dayId) || dayId <= 0) {
      throw httpError('Invalid business day id', 400);
    }
    const body = req.body || {};
    const countedCashCents = validateCents(body.counted_cash_cents, 'counted_cash_cents');
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null;
    const closedBy = String((req as AuthedRequest).user?.userId || '');
    if (!closedBy) throw httpError('Authentication required', 401);

    const db = getDatabase();
    const userRow = db.prepare(`SELECT name FROM users WHERE id = ?`).get(closedBy) as
      | { name: string }
      | undefined;

    const closedDay = withTxn(() => {
      const day = db.prepare(`SELECT * FROM business_days WHERE id = ?`).get(dayId) as
        | BusinessDayRow
        | undefined;
      if (!day) throw httpError('Business day not found', 404);
      if (day.status !== 'open') {
        throw httpError('This business day is already closed', 409, 'day_already_closed');
      }

      const openSessions = listOpenSessions(db);
      if (openSessions.length > 0) {
        const first = openSessions[0];
        throw Object.assign(
          httpError(
            `Close open shift #${first.id} (${first.opened_by_name}) before closing business day #${day.day_number}`,
            409,
            'open_shift_blocks_day_close',
          ),
          {
            blockingShift: {
              id: first.id,
              opened_by_name: first.opened_by_name,
              opened_at: first.opened_at,
            },
            blockingShifts: openSessions.map((s) => ({
              id: s.id,
              opened_by: s.opened_by,
              opened_by_name: s.opened_by_name,
              opened_at: s.opened_at,
            })),
          },
        );
      }

      const closedAt = now();
      const movements = listDrawerMovementsForWindow(db, day.opened_at, closedAt, day.id);
      const queryEnd = closedAt <= day.opened_at ? addOneSecondSqlTimestamp(closedAt) : closedAt;
      const openingFloatOverride =
        Number(day.opening_float_cents || 0) > 0 ? Number(day.opening_float_cents) : null;
      const aggregates = computePeriodAggregates(
        db,
        day.opened_at,
        queryEnd,
        movements,
        openingFloatOverride,
      );
      const expectedCashCents = expectedCashFromAggregates(aggregates);
      const varianceCents = countedCashCents - expectedCashCents;
      const zNumber = nextZNumber();
      const businessDate = localDateInTimezone(
        parseDbTimestamp(day.opened_at),
        tenantTimezone(),
        tenantBusinessDayStartTime(db),
      );

      const insert = db
        .prepare(
          `
          INSERT INTO cash_closures (
            scope, business_date, period_start, period_end,
            opening_float_cents, expected_cash_cents, counted_cash_cents, variance_cents,
            gross_collected_cents, refunded_cents, net_collected_cents,
            bill_count, refund_count,
            payment_methods_json, staff_sales_json, tax_components_json,
            pay_in_cents, pay_out_cents, safe_drop_cents, cash_movements_json,
            z_number, closed_by, notes, created_at, business_day_id
          ) VALUES (
            'day', ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?
          )
        `,
        )
        .run(
          businessDate,
          day.opened_at,
          closedAt,
          aggregates.openingFloatCents,
          expectedCashCents,
          countedCashCents,
          varianceCents,
          aggregates.grossCollectedCents,
          aggregates.refundedCents,
          aggregates.netCollectedCents,
          aggregates.billCount,
          aggregates.refundCount,
          JSON.stringify(aggregates.paymentMethods),
          JSON.stringify(aggregates.staffSales),
          JSON.stringify(aggregates.taxComponents),
          aggregates.payInCents,
          aggregates.payOutCents,
          aggregates.safeDropCents,
          JSON.stringify(aggregates.cashMovements),
          zNumber,
          closedBy,
          notes,
          closedAt,
          day.id,
        );
      const closureId = Number(insert.lastInsertRowid);

      db.prepare(
        `
        UPDATE business_days
        SET status = 'closed', closed_at = ?, closed_by = ?, closed_by_name = ?, closure_id = ?, notes = COALESCE(?, notes)
        WHERE id = ?
      `,
      ).run(closedAt, closedBy, userRow?.name ?? closedBy, closureId, notes, day.id);

      return db.prepare(`SELECT * FROM business_days WHERE id = ?`).get(day.id) as BusinessDayRow;
    });

    const payload = buildBusinessDayPayload(db, closedDay);
    res.status(201).json({
      day: payload,
      zReport: payload.zReport,
      dayShifts: payload.dayShifts,
      dayShiftsSummary: payload.dayShiftsSummary,
    });
  } catch (error: unknown) {
    res.locals.postHogError = error;
    const status = errorStatus(error);
    const payload: Record<string, unknown> = {
      error: errorMessage(error, 'Failed to close business day'),
    };
    if (typeof error === 'object' && error !== null) {
      if ('diagnosticCode' in error) {
        payload.display_code = String((error as { diagnosticCode: unknown }).diagnosticCode);
      }
      if ('blockingShift' in error) {
        payload.blocking_shift = (error as { blockingShift: unknown }).blockingShift;
      }
      if ('blockingShifts' in error) {
        payload.blocking_shifts = (error as { blockingShifts: unknown }).blockingShifts;
      }
    }
    res.status(status).json(payload);
  }
});

export const businessDayRoutes = router;
