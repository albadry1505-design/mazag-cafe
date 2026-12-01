import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import {
  getDatabase,
  getSettingValue,
  localDateInTimezone,
  now,
  parseDbTimestamp,
  recordAuthAudit,
  tenantBusinessDayStartTime,
  verifyPinAsync,
  withTxn,
} from '../db';
import {
  RegionalNotConfiguredError,
  getCurrencyFractionDigits,
  getCurrencySymbol,
  isValidTimeZone,
  resolveRegionalSnapshot,
} from '../countries';
import {
  FAILED_LOGIN_LOCKOUT_MINUTES,
  checkLoginRateLimit,
  incrementFailedLogin,
  normalizeIpForPinRateLimit,
  resetSuccessfulLogin,
  withPinVerificationLock,
} from '../middleware/security';
import { toCsvRow } from '../lib/csv';

export type AttendanceStatus = 'open' | 'closed' | 'voided';
export type PunchMethod = 'pin' | 'manual';
export type PayrollPaymentMethod = 'cash' | 'bank_transfer' | 'other';
export type PayrollPaymentStatus = 'paid' | 'voided';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WALL_CLOCK_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const SHIFT_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_NOTES_LENGTH = 500;
const MAX_RANGE_DAYS = 366;

export class TimeclockServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly extra?: Record<string, unknown>;

  constructor(
    statusCode: number,
    message: string,
    code: string,
    extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TimeclockServiceError';
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}

export interface StoreTimeclockContext {
  business_date: string;
  timezone: string;
  business_day_start_time: string;
  currency_code: string;
  currency_symbol: string;
  currency_fraction_digits: number;
  store_time_now: string;
}

export interface AttendanceLogRecord {
  id: string;
  user_id: string;
  staff_name: string;
  staff_role: string;
  business_date: string;
  clock_in_at: string;
  clock_out_at: string | null;
  scheduled_start_time: string | null;
  scheduled_end_time: string | null;
  grace_minutes: number;
  late_minutes: number;
  early_leave_minutes: number;
  worked_minutes: number | null;
  hourly_rate_snapshot?: number;
  pay_amount?: number | null;
  status: AttendanceStatus;
  clock_in_method: PunchMethod;
  clock_out_method: PunchMethod | null;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface TimeclockStaffItem {
  id: string;
  name: string;
  role: string;
  has_pin: boolean;
  shift_start_time: string | null;
  shift_end_time: string | null;
  late_grace_minutes: number;
  active_shift: {
    id: string;
    business_date: string;
    clock_in_at: string;
    late_minutes: number;
  } | null;
}

export interface PayrollStaffSummary {
  user_id: string;
  staff_name: string;
  staff_role: string;
  is_active: boolean;
  has_pin: boolean;
  hourly_rate: number;
  shift_start_time: string | null;
  shift_end_time: string | null;
  late_grace_minutes: number;
  closed_shifts_count: number;
  open_shifts_count: number;
  late_shifts_count: number;
  total_worked_minutes: number;
  total_worked_hours: number;
  total_late_minutes: number;
  total_early_leave_minutes: number;
  gross_pay: number;
  paid_base_amount: number;
  total_bonuses: number;
  total_deductions: number;
  total_net_paid: number;
  remaining_due: number;
}

export interface PayrollPaymentRecord {
  id: string;
  user_id: string;
  staff_name: string;
  staff_role: string;
  period_start: string;
  period_end: string;
  worked_minutes: number;
  late_minutes: number;
  hourly_rate: number;
  base_pay: number;
  bonus_amount: number;
  deduction_amount: number;
  net_pay: number;
  currency_code: string;
  payment_method: PayrollPaymentMethod;
  notes: string | null;
  status: PayrollPaymentStatus;
  paid_at: string;
  created_by: string;
  created_by_name: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  created_at: string;
  updated_at: string;
}

function roundCurrency(value: Decimal.Value, fractionDigits: number): number {
  return new Decimal(value).toDecimalPlaces(fractionDigits, Decimal.ROUND_HALF_UP).toNumber();
}

export function resolveStoreTimeclockContext(): StoreTimeclockContext {
  const country = getSettingValue('country') ?? undefined;
  const currencySetting = getSettingValue('currency') ?? undefined;
  const timezoneSetting = getSettingValue('timezone') ?? undefined;
  const businessDayStartTime = tenantBusinessDayStartTime();

  let timezone = 'UTC';
  let currencyCode = (currencySetting || '').trim().toUpperCase();
  let currencySymbol = currencyCode ? getCurrencySymbol(currencyCode) : '';
  let currencyFractionDigits = currencyCode ? getCurrencyFractionDigits(currencyCode) : 2;

  try {
    const snapshot = resolveRegionalSnapshot({
      country,
      currency: currencySetting,
      timezone: timezoneSetting,
    });
    timezone = snapshot.timezone;
    currencyCode = snapshot.currency;
    currencySymbol = snapshot.currencySymbol;
    currencyFractionDigits = snapshot.currencyFractionDigits;
  } catch (err) {
    if (!(err instanceof RegionalNotConfiguredError)) {
      throw err;
    }
    if (timezoneSetting && isValidTimeZone(timezoneSetting.trim())) {
      timezone = timezoneSetting.trim();
    }
  }

  const instant = new Date();
  return {
    business_date: localDateInTimezone(instant, timezone, businessDayStartTime),
    timezone,
    business_day_start_time: businessDayStartTime,
    currency_code: currencyCode,
    currency_symbol: currencySymbol,
    currency_fraction_digits: currencyFractionDigits,
    store_time_now: instant.toISOString(),
  };
}

function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function nextCalendarDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

const wallClockFormatCache = new Map<string, Intl.DateTimeFormat>();

function wallClockFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = wallClockFormatCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    wallClockFormatCache.set(timezone, formatter);
  }
  return formatter;
}

function wallClockParts(instantMs: number, formatter: Intl.DateTimeFormat) {
  const parts = formatter.formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const rawHour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: get('minute'),
    second: get('second'),
  };
}

function timezoneOffsetMsAt(instantMs: number, formatter: Intl.DateTimeFormat): number {
  const local = wallClockParts(instantMs, formatter);
  const wholeSec = Math.floor(instantMs / 1000) * 1000;
  return (
    Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) -
    wholeSec
  );
}

function resolveLocalWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
  allowAmbiguousFirst = true,
): Date {
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw new TimeclockServiceError(400, 'Invalid date or time value', 'invalid_datetime');
  }

  const formatter = wallClockFormatter(timezone);
  const wallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsets = new Set<number>();
  const windowMs = 16 * 60 * 60 * 1000;
  const stepMs = 15 * 60 * 1000;
  for (let probe = wallUtcMs - windowMs; probe <= wallUtcMs + windowMs; probe += stepMs) {
    offsets.add(timezoneOffsetMsAt(probe, formatter));
  }
  let refined = wallUtcMs;
  for (let i = 0; i < 3; i++) {
    const off = timezoneOffsetMsAt(refined, formatter);
    offsets.add(off);
    refined = wallUtcMs - off;
  }

  const matches = Array.from(offsets)
    .map((off) => wallUtcMs - off)
    .sort((a, b) => a - b)
    .filter((candidateMs, idx, arr) => {
      if (idx > 0 && arr[idx - 1] === candidateMs) return false;
      const actual = wallClockParts(candidateMs, formatter);
      return (
        actual.year === year &&
        actual.month === month &&
        actual.day === day &&
        actual.hour === hour &&
        actual.minute === minute &&
        actual.second === second
      );
    });

  if (matches.length === 0) {
    throw new TimeclockServiceError(
      400,
      'Selected local time does not exist in store timezone (DST gap)',
      'dst_nonexistent_time',
    );
  }
  if (matches.length > 1 && !allowAmbiguousFirst) {
    throw new TimeclockServiceError(
      400,
      'Selected local time is ambiguous in store timezone (DST overlap)',
      'dst_ambiguous_time',
    );
  }
  return new Date(matches[0]);
}

function localWallClockStringToDate(raw: unknown, timezone: string, fieldName: string): Date {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new TimeclockServiceError(400, `${fieldName} is required`, 'invalid_datetime');
  }
  const m = WALL_CLOCK_RE.exec(raw.trim());
  if (!m) {
    throw new TimeclockServiceError(
      400,
      `${fieldName} must be formatted as YYYY-MM-DDTHH:MM`,
      'invalid_datetime',
    );
  }
  return resolveLocalWallClockToUtc(
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    m[6] !== undefined ? Number(m[6]) : 0,
    timezone,
  );
}

function parseUtcTimestampInput(raw: unknown, fieldName: string): Date {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new TimeclockServiceError(400, `${fieldName} is required`, 'invalid_datetime');
  }
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const dt = parseDbTimestamp(trimmed);
    if (Number.isNaN(dt.getTime())) {
      throw new TimeclockServiceError(400, `${fieldName} is invalid`, 'invalid_datetime');
    }
    return dt;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    const dt = new Date(trimmed);
    if (Number.isNaN(dt.getTime())) {
      throw new TimeclockServiceError(400, `${fieldName} is invalid`, 'invalid_datetime');
    }
    return dt;
  }
  throw new TimeclockServiceError(
    400,
    `${fieldName} must be an ISO-8601 UTC timestamp or YYYY-MM-DD HH:MM:SS`,
    'invalid_datetime',
  );
}

function formatUtcDb(date: Date): string {
  return date.toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function resolveScheduledStartInstant(
  businessDate: string,
  scheduledStartTime: string,
  businessDayStartTime: string,
  timezone: string,
): Date | null {
  const m = SHIFT_TIME_RE.exec(scheduledStartTime);
  if (!m) return null;
  const calendarDate =
    scheduledStartTime < businessDayStartTime ? nextCalendarDate(businessDate) : businessDate;
  const [y, mo, d] = calendarDate.split('-').map(Number);
  try {
    return resolveLocalWallClockToUtc(y, mo, d, Number(m[1]), Number(m[2]), 0, timezone);
  } catch {
    return null;
  }
}

function resolveScheduledEndInstant(
  businessDate: string,
  scheduledStartTime: string | null,
  scheduledEndTime: string,
  businessDayStartTime: string,
  timezone: string,
): Date | null {
  const m = SHIFT_TIME_RE.exec(scheduledEndTime);
  if (!m) return null;
  let calendarDate =
    scheduledEndTime < businessDayStartTime ? nextCalendarDate(businessDate) : businessDate;
  if (scheduledStartTime && SHIFT_TIME_RE.test(scheduledStartTime)) {
    const startCalendarDate =
      scheduledStartTime < businessDayStartTime ? nextCalendarDate(businessDate) : businessDate;
    calendarDate =
      scheduledEndTime <= scheduledStartTime ? nextCalendarDate(startCalendarDate) : startCalendarDate;
  }
  const [y, mo, d] = calendarDate.split('-').map(Number);
  try {
    return resolveLocalWallClockToUtc(y, mo, d, Number(m[1]), Number(m[2]), 0, timezone);
  } catch {
    return null;
  }
}

function computeAttendanceMetrics(params: {
  clockIn: Date;
  clockOut: Date | null;
  businessDate: string;
  businessDayStartTime: string;
  timezone: string;
  scheduledStartTime: string | null;
  scheduledEndTime: string | null;
  graceMinutes: number;
  hourlyRate: number;
  fractionDigits: number;
}) {
  let lateMinutes = 0;
  if (params.scheduledStartTime) {
    const scheduledStart = resolveScheduledStartInstant(
      params.businessDate,
      params.scheduledStartTime,
      params.businessDayStartTime,
      params.timezone,
    );
    if (scheduledStart) {
      const diffMinutes = Math.floor((params.clockIn.getTime() - scheduledStart.getTime()) / 60000);
      if (diffMinutes > params.graceMinutes) {
        lateMinutes = diffMinutes;
      }
    }
  }

  let workedMinutes: number | null = null;
  let earlyLeaveMinutes = 0;
  let payAmount: number | null = null;

  if (params.clockOut) {
    const diffMs = params.clockOut.getTime() - params.clockIn.getTime();
    if (diffMs < 0) {
      throw new TimeclockServiceError(
        400,
        'Clock-out time cannot be earlier than clock-in time',
        'invalid_clock_out_order',
      );
    }
    workedMinutes = Math.round(diffMs / 60000);
    payAmount = roundCurrency(
      new Decimal(workedMinutes).div(60).mul(params.hourlyRate),
      params.fractionDigits,
    );

    if (params.scheduledEndTime) {
      const scheduledEnd = resolveScheduledEndInstant(
        params.businessDate,
        params.scheduledStartTime,
        params.scheduledEndTime,
        params.businessDayStartTime,
        params.timezone,
      );
      if (scheduledEnd) {
        const earlyDiff = Math.floor((scheduledEnd.getTime() - params.clockOut.getTime()) / 60000);
        earlyLeaveMinutes = earlyDiff > 0 ? earlyDiff : 0;
      }
    }
  }

  return {
    lateMinutes,
    earlyLeaveMinutes,
    workedMinutes,
    payAmount,
  };
}

function normalizeOptionalNotes(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new TimeclockServiceError(400, 'notes must be a string', 'invalid_notes');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_NOTES_LENGTH) {
    throw new TimeclockServiceError(
      400,
      `notes must be at most ${MAX_NOTES_LENGTH} characters`,
      'notes_too_long',
    );
  }
  return trimmed;
}

function normalizeDateRange(fromInput: unknown, toInput: unknown, fallbackDate: string): {
  from: string;
  to: string;
} {
  const from = typeof fromInput === 'string' && fromInput.trim() ? fromInput.trim() : fallbackDate;
  const to = typeof toInput === 'string' && toInput.trim() ? toInput.trim() : fallbackDate;
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) {
    throw new TimeclockServiceError(
      400,
      'from and to must be valid YYYY-MM-DD dates',
      'invalid_date_range',
    );
  }
  if (from > to) {
    throw new TimeclockServiceError(
      400,
      'from date cannot be after to date',
      'reversed_date_range',
    );
  }
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  const spanDays = Math.round((toMs - fromMs) / (24 * 60 * 60 * 1000)) + 1;
  if (spanDays > MAX_RANGE_DAYS) {
    throw new TimeclockServiceError(
      400,
      `Date range cannot exceed ${MAX_RANGE_DAYS} days`,
      'date_range_too_large',
    );
  }
  return { from, to };
}

function sanitizeAttendanceRow(
  row: AttendanceLogRecord,
  includePay: boolean,
): AttendanceLogRecord {
  if (includePay) return row;
  const { hourly_rate_snapshot: _rate, pay_amount: _pay, ...rest } = row;
  return rest;
}

function fetchAttendanceRowById(id: string): AttendanceLogRecord | null {
  const db = getDatabase();
  const row = db
    .prepare(`
      SELECT
        logs.*,
        users.name AS staff_name,
        users.role AS staff_role
      FROM staff_attendance_logs logs
      JOIN users ON users.id = logs.user_id
      WHERE logs.id = ?
    `)
    .get(id) as AttendanceLogRecord | undefined;
  return row ?? null;
}

export function listTimeclockStaff(): TimeclockStaffItem[] {
  const db = getDatabase();
  const staffRows = db
    .prepare(`
      SELECT
        id,
        name,
        role,
        (pin_hash IS NOT NULL) AS has_pin,
        shift_start_time,
        shift_end_time,
        late_grace_minutes
      FROM users
      WHERE is_active = 1
      ORDER BY CASE role
        WHEN 'owner' THEN 1
        WHEN 'manager' THEN 2
        WHEN 'cashier' THEN 3
        WHEN 'server' THEN 4
        WHEN 'chef' THEN 5
        ELSE 6
      END, name COLLATE NOCASE ASC
    `)
    .all() as Array<{
    id: string;
    name: string;
    role: string;
    has_pin: number;
    shift_start_time: string | null;
    shift_end_time: string | null;
    late_grace_minutes: number | null;
  }>;

  const openShifts = db
    .prepare(`
      SELECT id, user_id, business_date, clock_in_at, late_minutes
      FROM staff_attendance_logs
      WHERE status = 'open'
    `)
    .all() as Array<{
    id: string;
    user_id: string;
    business_date: string;
    clock_in_at: string;
    late_minutes: number;
  }>;
  const openByUser = new Map(openShifts.map((row) => [row.user_id, row]));

  return staffRows.map((row) => {
    const active = openByUser.get(row.id) ?? null;
    return {
      id: String(row.id),
      name: String(row.name),
      role: String(row.role),
      has_pin: Boolean(row.has_pin),
      shift_start_time: row.shift_start_time ?? null,
      shift_end_time: row.shift_end_time ?? null,
      late_grace_minutes: Number(row.late_grace_minutes ?? 0),
      active_shift: active
        ? {
            id: active.id,
            business_date: active.business_date,
            clock_in_at: active.clock_in_at,
            late_minutes: Number(active.late_minutes ?? 0),
          }
        : null,
    };
  });
}

export async function punchWithPin(opts: {
  userId: string;
  pin: string;
  action?: unknown;
  notes?: unknown;
  actorUserId: string;
  ip: string;
  includePay: boolean;
}): Promise<{ action: 'clock_in' | 'clock_out'; entry: AttendanceLogRecord }> {
  const userId = typeof opts.userId === 'string' ? opts.userId.trim() : '';
  const rawPin = typeof opts.pin === 'string' ? opts.pin.trim() : String(opts.pin ?? '').trim();
  const requestedAction = opts.action === undefined || opts.action === null ? 'auto' : String(opts.action);

  if (!userId) {
    throw new TimeclockServiceError(400, 'user_id is required', 'user_id_required');
  }
  if (!['auto', 'clock_in', 'clock_out'].includes(requestedAction)) {
    throw new TimeclockServiceError(
      400,
      'action must be one of: auto, clock_in, clock_out',
      'invalid_punch_action',
    );
  }

  const notes = normalizeOptionalNotes(opts.notes);
  const db = getDatabase();
  const canonicalIp = normalizeIpForPinRateLimit(opts.ip);
  const pinRateKey = `${canonicalIp}:timeclock-pin:${userId}`;
  const pinLockKey = `pin-user:${userId}`;

  const verifiedHash = await withPinVerificationLock<string>(pinLockKey, async () => {
    const rateLimit = checkLoginRateLimit(pinRateKey);
    if (!rateLimit.allowed) {
      const waitMinutes = rateLimit.waitMinutes || 0;
      recordAuthAudit(db, {
        userId,
        eventType: 'timeclock_pin',
        outcome: 'rate_limited',
        ipAddress: opts.ip,
        details: { wait_minutes: waitMinutes },
      });
      throw new TimeclockServiceError(
        429,
        `Too many failed PIN attempts. Try again in ${waitMinutes} minutes.`,
        'pin_rate_limited',
        { wait_minutes: waitMinutes },
      );
    }

    const userRow = db.prepare('SELECT id, is_active, pin_hash FROM users WHERE id = ?').get(userId) as
      | { id: string; is_active: number; pin_hash: string | null }
      | undefined;

    if (!userRow || userRow.is_active !== 1) {
      const remaining = incrementFailedLogin(pinRateKey);
      recordAuthAudit(db, {
        userId,
        eventType: 'timeclock_pin',
        outcome: 'failure',
        ipAddress: opts.ip,
        details: { reason: userRow ? 'user_inactive' : 'user_not_found', attempts_remaining: remaining },
      });
      throw new TimeclockServiceError(401, 'Invalid credentials', 'invalid_pin', {
        attempts_remaining: remaining,
        lockout_minutes: remaining === 0 ? FAILED_LOGIN_LOCKOUT_MINUTES : undefined,
      });
    }

    if (!userRow.pin_hash) {
      throw new TimeclockServiceError(
        400,
        'PIN is not configured for this staff member',
        'pin_not_configured',
      );
    }

    if (!/^\d{4,6}$/.test(rawPin)) {
      const remaining = incrementFailedLogin(pinRateKey);
      recordAuthAudit(db, {
        userId,
        eventType: 'timeclock_pin',
        outcome: 'failure',
        ipAddress: opts.ip,
        details: { reason: 'invalid_pin_format', attempts_remaining: remaining },
      });
      throw new TimeclockServiceError(401, 'Invalid PIN', 'invalid_pin', {
        attempts_remaining: remaining,
        lockout_minutes: remaining === 0 ? FAILED_LOGIN_LOCKOUT_MINUTES : undefined,
      });
    }

    let matches = false;
    try {
      matches = await verifyPinAsync(userRow.pin_hash, rawPin);
    } catch {
      matches = false;
    }

    if (!matches) {
      const remaining = incrementFailedLogin(pinRateKey);
      recordAuthAudit(db, {
        userId,
        eventType: 'timeclock_pin',
        outcome: 'failure',
        ipAddress: opts.ip,
        details: { reason: 'invalid_pin', attempts_remaining: remaining },
      });
      throw new TimeclockServiceError(401, 'Invalid PIN', 'invalid_pin', {
        attempts_remaining: remaining,
        lockout_minutes: remaining === 0 ? FAILED_LOGIN_LOCKOUT_MINUTES : undefined,
      });
    }

    return userRow.pin_hash;
  });

  const ctx = resolveStoreTimeclockContext();
  const result = withTxn(() => {
    const liveUser = db
      .prepare(`
        SELECT id, is_active, pin_hash, hourly_rate, shift_start_time, shift_end_time, late_grace_minutes
        FROM users WHERE id = ?
      `)
      .get(userId) as
      | {
          id: string;
          is_active: number;
          pin_hash: string | null;
          hourly_rate: number | null;
          shift_start_time: string | null;
          shift_end_time: string | null;
          late_grace_minutes: number | null;
        }
      | undefined;

    if (!liveUser || liveUser.is_active !== 1 || !liveUser.pin_hash || liveUser.pin_hash !== verifiedHash) {
      throw new TimeclockServiceError(401, 'Staff credentials changed', 'pin_changed');
    }

    const openShift = db
      .prepare(`SELECT * FROM staff_attendance_logs WHERE user_id = ? AND status = 'open'`)
      .get(userId) as AttendanceLogRecord | undefined;

    const currentInstant = new Date();
    const currentDbTs = formatUtcDb(currentInstant);

    if (!openShift) {
      if (requestedAction === 'clock_out') {
        throw new TimeclockServiceError(
          409,
          'Staff member is not currently clocked in',
          'not_clocked_in',
        );
      }

      const businessDate = localDateInTimezone(
        currentInstant,
        ctx.timezone,
        ctx.business_day_start_time,
      );
      const scheduledStartTime = liveUser.shift_start_time ?? null;
      const scheduledEndTime = liveUser.shift_end_time ?? null;
      const graceMinutes = Number(liveUser.late_grace_minutes ?? 0);
      const hourlyRate = Number(liveUser.hourly_rate ?? 0);

      const metrics = computeAttendanceMetrics({
        clockIn: currentInstant,
        clockOut: null,
        businessDate,
        businessDayStartTime: ctx.business_day_start_time,
        timezone: ctx.timezone,
        scheduledStartTime,
        scheduledEndTime,
        graceMinutes,
        hourlyRate,
        fractionDigits: ctx.currency_fraction_digits,
      });

      const id = randomUUID();
      db.prepare(`
        INSERT INTO staff_attendance_logs (
          id, user_id, business_date, clock_in_at, clock_out_at,
          scheduled_start_time, scheduled_end_time, grace_minutes,
          late_minutes, early_leave_minutes, worked_minutes,
          hourly_rate_snapshot, pay_amount, status,
          clock_in_method, clock_out_method, notes,
          created_by, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, NULL, ?, NULL, 'open', 'pin', NULL, ?, ?, ?, ?, ?)
      `).run(
        id,
        userId,
        businessDate,
        currentDbTs,
        scheduledStartTime,
        scheduledEndTime,
        graceMinutes,
        metrics.lateMinutes,
        hourlyRate,
        notes,
        opts.actorUserId,
        opts.actorUserId,
        currentDbTs,
        currentDbTs,
      );

      return { action: 'clock_in' as const, id };
    }

    if (requestedAction === 'clock_in') {
      throw new TimeclockServiceError(
        409,
        'Staff member already has an open shift',
        'already_clocked_in',
      );
    }

    const clockInDate = parseDbTimestamp(openShift.clock_in_at);
    const metrics = computeAttendanceMetrics({
      clockIn: clockInDate,
      clockOut: currentInstant,
      businessDate: openShift.business_date,
      businessDayStartTime: ctx.business_day_start_time,
      timezone: ctx.timezone,
      scheduledStartTime: openShift.scheduled_start_time ?? null,
      scheduledEndTime: openShift.scheduled_end_time ?? null,
      graceMinutes: Number(openShift.grace_minutes ?? 0),
      hourlyRate: Number(openShift.hourly_rate_snapshot ?? 0),
      fractionDigits: ctx.currency_fraction_digits,
    });

    const combinedNotes = notes
      ? openShift.notes
        ? `${openShift.notes} | ${notes}`
        : notes
      : openShift.notes;

    db.prepare(`
      UPDATE staff_attendance_logs SET
        clock_out_at = ?,
        early_leave_minutes = ?,
        worked_minutes = ?,
        pay_amount = ?,
        status = 'closed',
        clock_out_method = 'pin',
        notes = ?,
        updated_by = ?,
        updated_at = ?
      WHERE id = ? AND status = 'open'
    `).run(
      currentDbTs,
      metrics.earlyLeaveMinutes,
      metrics.workedMinutes,
      metrics.payAmount,
      combinedNotes,
      opts.actorUserId,
      currentDbTs,
      openShift.id,
    );

    return { action: 'clock_out' as const, id: openShift.id };
  });

  resetSuccessfulLogin(pinRateKey);
  recordAuthAudit(db, {
    userId,
    eventType: 'timeclock_pin',
    outcome: 'success',
    ipAddress: opts.ip,
    details: { action: result.action, attendance_id: result.id },
  });

  const entry = fetchAttendanceRowById(result.id);
  if (!entry) {
    throw new TimeclockServiceError(500, 'Attendance record could not be reloaded', 'internal_error');
  }

  return {
    action: result.action,
    entry: sanitizeAttendanceRow(entry, opts.includePay),
  };
}

export function listAttendanceLogs(filters: {
  from?: unknown;
  to?: unknown;
  userId?: unknown;
  status?: unknown;
  lateOnly?: unknown;
  limit?: unknown;
  offset?: unknown;
}) {
  const ctx = resolveStoreTimeclockContext();
  const { from, to } = normalizeDateRange(filters.from, filters.to, ctx.business_date);
  const userId =
    typeof filters.userId === 'string' && filters.userId.trim() ? filters.userId.trim() : null;
  const status =
    typeof filters.status === 'string' && filters.status.trim() ? filters.status.trim() : 'all';
  if (!['all', 'open', 'closed', 'voided'].includes(status)) {
    throw new TimeclockServiceError(
      400,
      'status must be one of: all, open, closed, voided',
      'invalid_status_filter',
    );
  }
  const lateOnly = filters.lateOnly === 'true' || filters.lateOnly === true;
  const limitRaw = Number.parseInt(String(filters.limit ?? '100'), 10);
  const offsetRaw = Number.parseInt(String(filters.offset ?? '0'), 10);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 100;
  const offset = Number.isInteger(offsetRaw) ? Math.max(offsetRaw, 0) : 0;

  const whereParts = ['logs.business_date >= ? AND logs.business_date <= ?'];
  const params: unknown[] = [from, to];

  if (userId) {
    whereParts.push('logs.user_id = ?');
    params.push(userId);
  }
  if (status !== 'all') {
    whereParts.push('logs.status = ?');
    params.push(status);
  }
  if (lateOnly) {
    whereParts.push('logs.late_minutes > 0');
  }

  const whereSql = whereParts.join(' AND ');
  const db = getDatabase();

  const logs = db
    .prepare(`
      SELECT
        logs.*,
        users.name AS staff_name,
        users.role AS staff_role
      FROM staff_attendance_logs logs
      JOIN users ON users.id = logs.user_id
      WHERE ${whereSql}
      ORDER BY logs.clock_in_at DESC, logs.created_at DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, limit, offset) as AttendanceLogRecord[];

  const summaryWhereParts = [
    "logs.status != 'voided'",
    'logs.business_date >= ? AND logs.business_date <= ?',
  ];
  const summaryParams: unknown[] = [from, to];
  if (userId) {
    summaryWhereParts.push('logs.user_id = ?');
    summaryParams.push(userId);
  }

  const summaryRow = db
    .prepare(`
      SELECT
        COUNT(*) AS total_shifts,
        SUM(CASE WHEN logs.status = 'open' THEN 1 ELSE 0 END) AS open_shifts,
        SUM(CASE WHEN logs.late_minutes > 0 THEN 1 ELSE 0 END) AS late_shifts,
        COALESCE(SUM(CASE WHEN logs.status = 'closed' THEN logs.worked_minutes ELSE 0 END), 0) AS total_worked_minutes,
        COALESCE(SUM(logs.late_minutes), 0) AS total_late_minutes,
        COALESCE(SUM(CASE WHEN logs.status = 'closed' THEN logs.pay_amount ELSE 0 END), 0) AS total_pay
      FROM staff_attendance_logs logs
      WHERE ${summaryWhereParts.join(' AND ')}
    `)
    .get(...summaryParams) as {
    total_shifts: number;
    open_shifts: number | null;
    late_shifts: number | null;
    total_worked_minutes: number | null;
    total_late_minutes: number | null;
    total_pay: number | null;
  };

  return {
    range: { from, to },
    logs,
    summary: {
      total_shifts: Number(summaryRow.total_shifts ?? 0),
      open_shifts: Number(summaryRow.open_shifts ?? 0),
      late_shifts: Number(summaryRow.late_shifts ?? 0),
      total_worked_minutes: Number(summaryRow.total_worked_minutes ?? 0),
      total_late_minutes: Number(summaryRow.total_late_minutes ?? 0),
      total_pay: roundCurrency(summaryRow.total_pay ?? 0, ctx.currency_fraction_digits),
    },
  };
}

export function createManualAttendanceLog(input: {
  userId: unknown;
  clockInAt?: unknown;
  clockOutAt?: unknown;
  localClockIn?: unknown;
  localClockOut?: unknown;
  notes?: unknown;
  actorUserId: string;
}): AttendanceLogRecord {
  const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
  if (!userId) {
    throw new TimeclockServiceError(400, 'user_id is required', 'user_id_required');
  }
  const notes = normalizeOptionalNotes(input.notes);
  const ctx = resolveStoreTimeclockContext();

  const clockIn =
    input.localClockIn !== undefined && input.localClockIn !== null && input.localClockIn !== ''
      ? localWallClockStringToDate(input.localClockIn, ctx.timezone, 'local_clock_in')
      : parseUtcTimestampInput(input.clockInAt, 'clock_in_at');

  const hasClockOut =
    (input.localClockOut !== undefined &&
      input.localClockOut !== null &&
      String(input.localClockOut).trim() !== '') ||
    (input.clockOutAt !== undefined &&
      input.clockOutAt !== null &&
      String(input.clockOutAt).trim() !== '');

  const clockOut = hasClockOut
    ? input.localClockOut !== undefined &&
      input.localClockOut !== null &&
      String(input.localClockOut).trim() !== ''
      ? localWallClockStringToDate(input.localClockOut, ctx.timezone, 'local_clock_out')
      : parseUtcTimestampInput(input.clockOutAt, 'clock_out_at')
    : null;

  const db = getDatabase();
  const id = withTxn(() => {
    const user = db
      .prepare(`
        SELECT id, is_active, hourly_rate, shift_start_time, shift_end_time, late_grace_minutes
        FROM users WHERE id = ?
      `)
      .get(userId) as
      | {
          id: string;
          is_active: number;
          hourly_rate: number | null;
          shift_start_time: string | null;
          shift_end_time: string | null;
          late_grace_minutes: number | null;
        }
      | undefined;

    if (!user) {
      throw new TimeclockServiceError(404, 'Staff member not found', 'staff_not_found');
    }

    if (!clockOut) {
      const existingOpen = db
        .prepare(`SELECT id FROM staff_attendance_logs WHERE user_id = ? AND status = 'open'`)
        .get(userId);
      if (existingOpen) {
        throw new TimeclockServiceError(
          409,
          'Staff member already has an open shift; provide clock_out_at or close the open shift first',
          'already_clocked_in',
        );
      }
    }

    const businessDate = localDateInTimezone(clockIn, ctx.timezone, ctx.business_day_start_time);
    const scheduledStartTime = user.shift_start_time ?? null;
    const scheduledEndTime = user.shift_end_time ?? null;
    const graceMinutes = Number(user.late_grace_minutes ?? 0);
    const hourlyRate = Number(user.hourly_rate ?? 0);

    const metrics = computeAttendanceMetrics({
      clockIn,
      clockOut,
      businessDate,
      businessDayStartTime: ctx.business_day_start_time,
      timezone: ctx.timezone,
      scheduledStartTime,
      scheduledEndTime,
      graceMinutes,
      hourlyRate,
      fractionDigits: ctx.currency_fraction_digits,
    });

    const newId = randomUUID();
    const tsNow = now();
    const status: AttendanceStatus = clockOut ? 'closed' : 'open';

    db.prepare(`
      INSERT INTO staff_attendance_logs (
        id, user_id, business_date, clock_in_at, clock_out_at,
        scheduled_start_time, scheduled_end_time, grace_minutes,
        late_minutes, early_leave_minutes, worked_minutes,
        hourly_rate_snapshot, pay_amount, status,
        clock_in_method, clock_out_method, notes,
        created_by, updated_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?)
    `).run(
      newId,
      userId,
      businessDate,
      formatUtcDb(clockIn),
      clockOut ? formatUtcDb(clockOut) : null,
      scheduledStartTime,
      scheduledEndTime,
      graceMinutes,
      metrics.lateMinutes,
      metrics.earlyLeaveMinutes,
      metrics.workedMinutes,
      hourlyRate,
      metrics.payAmount,
      status,
      clockOut ? 'manual' : null,
      notes,
      optsActorId(input.actorUserId),
      optsActorId(input.actorUserId),
      tsNow,
      tsNow,
    );

    return newId;
  });

  const created = fetchAttendanceRowById(id);
  if (!created) {
    throw new TimeclockServiceError(500, 'Attendance record could not be loaded', 'internal_error');
  }
  return created;
}

function optsActorId(value: string): string {
  return String(value || '').trim();
}

export function updateAttendanceLog(
  id: string,
  input: {
    clockInAt?: unknown;
    clockOutAt?: unknown;
    localClockIn?: unknown;
    localClockOut?: unknown;
    hourlyRate?: unknown;
    notes?: unknown;
    actorUserId: string;
  },
): AttendanceLogRecord {
  const ctx = resolveStoreTimeclockContext();
  const db = getDatabase();

  withTxn(() => {
    const existing = db
      .prepare('SELECT * FROM staff_attendance_logs WHERE id = ?')
      .get(id) as AttendanceLogRecord | undefined;

    if (!existing) {
      throw new TimeclockServiceError(404, 'Attendance record not found', 'attendance_not_found');
    }
    if (existing.status === 'voided') {
      throw new TimeclockServiceError(409, 'Cannot edit a voided attendance record', 'attendance_voided');
    }

    const clockIn =
      input.localClockIn !== undefined && input.localClockIn !== null && String(input.localClockIn).trim() !== ''
        ? localWallClockStringToDate(input.localClockIn, ctx.timezone, 'local_clock_in')
        : input.clockInAt !== undefined && input.clockInAt !== null && String(input.clockInAt).trim() !== ''
          ? parseUtcTimestampInput(input.clockInAt, 'clock_in_at')
          : parseDbTimestamp(existing.clock_in_at);

    let clockOut: Date | null;
    if (input.localClockOut === null || input.clockOutAt === null || input.localClockOut === '' || input.clockOutAt === '') {
      clockOut = null;
    } else if (input.localClockOut !== undefined) {
      clockOut = localWallClockStringToDate(input.localClockOut, ctx.timezone, 'local_clock_out');
    } else if (input.clockOutAt !== undefined) {
      clockOut = parseUtcTimestampInput(input.clockOutAt, 'clock_out_at');
    } else {
      clockOut = existing.clock_out_at ? parseDbTimestamp(existing.clock_out_at) : null;
    }

    if (!clockOut && existing.status === 'closed') {
      const otherOpen = db
        .prepare(`SELECT id FROM staff_attendance_logs WHERE user_id = ? AND status = 'open' AND id != ?`)
        .get(existing.user_id, id);
      if (otherOpen) {
        throw new TimeclockServiceError(
          409,
          'Staff member already has another open shift',
          'already_clocked_in',
        );
      }
    }

    let hourlyRate = Number(existing.hourly_rate_snapshot ?? 0);
    if (input.hourlyRate !== undefined) {
      const parsed = Number(input.hourlyRate);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000) {
        throw new TimeclockServiceError(
          400,
          'hourly_rate must be a non-negative number up to 1,000,000',
          'invalid_hourly_rate',
        );
      }
      hourlyRate = Number(parsed.toFixed(4));
    }

    const notes = input.notes !== undefined ? normalizeOptionalNotes(input.notes) : existing.notes;
    const businessDate = localDateInTimezone(clockIn, ctx.timezone, ctx.business_day_start_time);

    const metrics = computeAttendanceMetrics({
      clockIn,
      clockOut,
      businessDate,
      businessDayStartTime: ctx.business_day_start_time,
      timezone: ctx.timezone,
      scheduledStartTime: existing.scheduled_start_time ?? null,
      scheduledEndTime: existing.scheduled_end_time ?? null,
      graceMinutes: Number(existing.grace_minutes ?? 0),
      hourlyRate,
      fractionDigits: ctx.currency_fraction_digits,
    });

    const nextStatus: AttendanceStatus = clockOut ? 'closed' : 'open';
    const nextClockOutMethod: PunchMethod | null = clockOut
      ? existing.clock_out_method ?? 'manual'
      : null;

    db.prepare(`
      UPDATE staff_attendance_logs SET
        business_date = ?,
        clock_in_at = ?,
        clock_out_at = ?,
        late_minutes = ?,
        early_leave_minutes = ?,
        worked_minutes = ?,
        hourly_rate_snapshot = ?,
        pay_amount = ?,
        status = ?,
        clock_out_method = ?,
        notes = ?,
        updated_by = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      businessDate,
      formatUtcDb(clockIn),
      clockOut ? formatUtcDb(clockOut) : null,
      metrics.lateMinutes,
      metrics.earlyLeaveMinutes,
      metrics.workedMinutes,
      hourlyRate,
      metrics.payAmount,
      nextStatus,
      nextClockOutMethod,
      notes,
      optsActorId(input.actorUserId),
      now(),
      id,
    );
  });

  const updated = fetchAttendanceRowById(id);
  if (!updated) {
    throw new TimeclockServiceError(500, 'Attendance record could not be loaded', 'internal_error');
  }
  return updated;
}

export function voidAttendanceLog(id: string, reasonInput: unknown, actorUserId: string): AttendanceLogRecord {
  const reason = normalizeOptionalNotes(reasonInput);
  if (!reason) {
    throw new TimeclockServiceError(400, 'reason is required to void an entry', 'void_reason_required');
  }
  const db = getDatabase();
  withTxn(() => {
    const existing = db
      .prepare('SELECT id, status FROM staff_attendance_logs WHERE id = ?')
      .get(id) as { id: string; status: AttendanceStatus } | undefined;
    if (!existing) {
      throw new TimeclockServiceError(404, 'Attendance record not found', 'attendance_not_found');
    }
    if (existing.status === 'voided') {
      throw new TimeclockServiceError(409, 'Attendance record is already voided', 'already_voided');
    }
    const ts = now();
    db.prepare(`
      UPDATE staff_attendance_logs SET
        status = 'voided',
        voided_at = ?,
        voided_by = ?,
        void_reason = ?,
        updated_by = ?,
        updated_at = ?
      WHERE id = ?
    `).run(ts, actorUserId, reason, actorUserId, ts, id);
  });

  const updated = fetchAttendanceRowById(id);
  if (!updated) {
    throw new TimeclockServiceError(500, 'Attendance record could not be loaded', 'internal_error');
  }
  return updated;
}

export function getPayrollSummary(filters: {
  from?: unknown;
  to?: unknown;
  userId?: unknown;
}) {
  const ctx = resolveStoreTimeclockContext();
  const defaultFrom = `${ctx.business_date.slice(0, 7)}-01`;
  const { from, to } = normalizeDateRange(filters.from ?? defaultFrom, filters.to, ctx.business_date);
  const userId =
    typeof filters.userId === 'string' && filters.userId.trim() ? filters.userId.trim() : null;

  const db = getDatabase();
  const users = db
    .prepare(`
      SELECT
        id, name, role, is_active, (pin_hash IS NOT NULL) AS has_pin,
        hourly_rate, shift_start_time, shift_end_time, late_grace_minutes
      FROM users
      ${userId ? 'WHERE id = ?' : ''}
      ORDER BY is_active DESC, role, name COLLATE NOCASE ASC
    `)
    .all(...(userId ? [userId] : [])) as Array<{
    id: string;
    name: string;
    role: string;
    is_active: number;
    has_pin: number;
    hourly_rate: number | null;
    shift_start_time: string | null;
    shift_end_time: string | null;
    late_grace_minutes: number | null;
  }>;

  const attendanceAggs = db
    .prepare(`
      SELECT
        user_id,
        SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed_shifts_count,
        SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_shifts_count,
        SUM(CASE WHEN status != 'voided' AND late_minutes > 0 THEN 1 ELSE 0 END) AS late_shifts_count,
        COALESCE(SUM(CASE WHEN status = 'closed' THEN worked_minutes ELSE 0 END), 0) AS total_worked_minutes,
        COALESCE(SUM(CASE WHEN status != 'voided' THEN late_minutes ELSE 0 END), 0) AS total_late_minutes,
        COALESCE(SUM(CASE WHEN status = 'closed' THEN early_leave_minutes ELSE 0 END), 0) AS total_early_leave_minutes,
        COALESCE(SUM(CASE WHEN status = 'closed' THEN pay_amount ELSE 0 END), 0) AS gross_pay
      FROM staff_attendance_logs
      WHERE business_date >= ? AND business_date <= ? AND status != 'voided'
      ${userId ? 'AND user_id = ?' : ''}
      GROUP BY user_id
    `)
    .all(...(userId ? [from, to, userId] : [from, to])) as Array<{
    user_id: string;
    closed_shifts_count: number;
    open_shifts_count: number;
    late_shifts_count: number;
    total_worked_minutes: number;
    total_late_minutes: number;
    total_early_leave_minutes: number;
    gross_pay: number;
  }>;

  const paymentAggs = db
    .prepare(`
      SELECT
        user_id,
        COALESCE(SUM(base_pay), 0) AS paid_base_amount,
        COALESCE(SUM(bonus_amount), 0) AS total_bonuses,
        COALESCE(SUM(deduction_amount), 0) AS total_deductions,
        COALESCE(SUM(net_pay), 0) AS total_net_paid
      FROM staff_payroll_payments
      WHERE status = 'paid' AND period_start <= ? AND period_end >= ?
      ${userId ? 'AND user_id = ?' : ''}
      GROUP BY user_id
    `)
    .all(...(userId ? [to, from, userId] : [to, from])) as Array<{
    user_id: string;
    paid_base_amount: number;
    total_bonuses: number;
    total_deductions: number;
    total_net_paid: number;
  }>;

  const attByUser = new Map(attendanceAggs.map((row) => [row.user_id, row]));
  const payByUser = new Map(paymentAggs.map((row) => [row.user_id, row]));

  const staff: PayrollStaffSummary[] = users
    .filter((u) => u.is_active === 1 || attByUser.has(u.id) || payByUser.has(u.id))
    .map((u) => {
      const att = attByUser.get(u.id);
      const pay = payByUser.get(u.id);
      const totalWorkedMinutes = Number(att?.total_worked_minutes ?? 0);
      const grossPay = roundCurrency(att?.gross_pay ?? 0, ctx.currency_fraction_digits);
      const paidBaseAmount = roundCurrency(pay?.paid_base_amount ?? 0, ctx.currency_fraction_digits);
      const totalBonuses = roundCurrency(pay?.total_bonuses ?? 0, ctx.currency_fraction_digits);
      const totalDeductions = roundCurrency(
        pay?.total_deductions ?? 0,
        ctx.currency_fraction_digits,
      );
      const totalNetPaid = roundCurrency(pay?.total_net_paid ?? 0, ctx.currency_fraction_digits);
      const remainingDue = Math.max(
        0,
        roundCurrency(new Decimal(grossPay).minus(paidBaseAmount), ctx.currency_fraction_digits),
      );

      return {
        user_id: u.id,
        staff_name: u.name,
        staff_role: u.role,
        is_active: u.is_active === 1,
        has_pin: Boolean(u.has_pin),
        hourly_rate: Number(u.hourly_rate ?? 0),
        shift_start_time: u.shift_start_time ?? null,
        shift_end_time: u.shift_end_time ?? null,
        late_grace_minutes: Number(u.late_grace_minutes ?? 0),
        closed_shifts_count: Number(att?.closed_shifts_count ?? 0),
        open_shifts_count: Number(att?.open_shifts_count ?? 0),
        late_shifts_count: Number(att?.late_shifts_count ?? 0),
        total_worked_minutes: totalWorkedMinutes,
        total_worked_hours: Number(new Decimal(totalWorkedMinutes).div(60).toDecimalPlaces(2).toNumber()),
        total_late_minutes: Number(att?.total_late_minutes ?? 0),
        total_early_leave_minutes: Number(att?.total_early_leave_minutes ?? 0),
        gross_pay: grossPay,
        paid_base_amount: paidBaseAmount,
        total_bonuses: totalBonuses,
        total_deductions: totalDeductions,
        total_net_paid: totalNetPaid,
        remaining_due: remainingDue,
      };
    });

  const totals = staff.reduce(
    (acc, row) => ({
      closed_shifts_count: acc.closed_shifts_count + row.closed_shifts_count,
      open_shifts_count: acc.open_shifts_count + row.open_shifts_count,
      late_shifts_count: acc.late_shifts_count + row.late_shifts_count,
      total_worked_minutes: acc.total_worked_minutes + row.total_worked_minutes,
      total_late_minutes: acc.total_late_minutes + row.total_late_minutes,
      gross_pay: roundCurrency(
        new Decimal(acc.gross_pay).plus(row.gross_pay),
        ctx.currency_fraction_digits,
      ),
      total_net_paid: roundCurrency(
        new Decimal(acc.total_net_paid).plus(row.total_net_paid),
        ctx.currency_fraction_digits,
      ),
      remaining_due: roundCurrency(
        new Decimal(acc.remaining_due).plus(row.remaining_due),
        ctx.currency_fraction_digits,
      ),
    }),
    {
      closed_shifts_count: 0,
      open_shifts_count: 0,
      late_shifts_count: 0,
      total_worked_minutes: 0,
      total_late_minutes: 0,
      gross_pay: 0,
      total_net_paid: 0,
      remaining_due: 0,
    },
  );

  return {
    range: { from, to },
    currency_code: ctx.currency_code,
    currency_symbol: ctx.currency_symbol,
    currency_fraction_digits: ctx.currency_fraction_digits,
    staff,
    totals: {
      ...totals,
      total_worked_hours: Number(
        new Decimal(totals.total_worked_minutes).div(60).toDecimalPlaces(2).toNumber(),
      ),
    },
  };
}

export function exportPayrollCsv(filters: { from?: unknown; to?: unknown; userId?: unknown }): {
  filename: string;
  csv: string;
} {
  const payroll = getPayrollSummary(filters);
  const header = toCsvRow([
    'Staff Name',
    'Role',
    'Hourly Rate',
    'Currency',
    'Closed Shifts',
    'Open Shifts',
    'Late Shifts',
    'Worked Minutes',
    'Worked Hours',
    'Late Minutes',
    'Gross Hourly Pay',
    'Paid Net',
    'Remaining Due',
  ]);
  const rows = payroll.staff.map((row) =>
    toCsvRow([
      row.staff_name,
      row.staff_role,
      row.hourly_rate,
      payroll.currency_code,
      row.closed_shifts_count,
      row.open_shifts_count,
      row.late_shifts_count,
      row.total_worked_minutes,
      row.total_worked_hours,
      row.total_late_minutes,
      row.gross_pay,
      row.total_net_paid,
      row.remaining_due,
    ]),
  );
  return {
    filename: `staff-payroll-${payroll.range.from}-to-${payroll.range.to}.csv`,
    csv: '\uFEFF' + [header, ...rows].join('\r\n') + '\r\n',
  };
}

export function listPayrollPayments(filters: {
  from?: unknown;
  to?: unknown;
  userId?: unknown;
  status?: unknown;
}): PayrollPaymentRecord[] {
  const ctx = resolveStoreTimeclockContext();
  const defaultFrom = `${ctx.business_date.slice(0, 7)}-01`;
  const { from, to } = normalizeDateRange(filters.from ?? defaultFrom, filters.to, ctx.business_date);
  const userId =
    typeof filters.userId === 'string' && filters.userId.trim() ? filters.userId.trim() : null;
  const status =
    typeof filters.status === 'string' && filters.status.trim() ? filters.status.trim() : 'all';
  if (!['all', 'paid', 'voided'].includes(status)) {
    throw new TimeclockServiceError(
      400,
      'status must be one of: all, paid, voided',
      'invalid_status_filter',
    );
  }

  const whereParts = ['pay.period_start <= ? AND pay.period_end >= ?'];
  const params: unknown[] = [to, from];
  if (userId) {
    whereParts.push('pay.user_id = ?');
    params.push(userId);
  }
  if (status !== 'all') {
    whereParts.push('pay.status = ?');
    params.push(status);
  }

  return getDatabase()
    .prepare(`
      SELECT
        pay.*,
        u.name AS staff_name,
        u.role AS staff_role,
        actor.name AS created_by_name
      FROM staff_payroll_payments pay
      JOIN users u ON u.id = pay.user_id
      LEFT JOIN users actor ON actor.id = pay.created_by
      WHERE ${whereParts.join(' AND ')}
      ORDER BY pay.paid_at DESC, pay.created_at DESC
      LIMIT 200
    `)
    .all(...params) as PayrollPaymentRecord[];
}

function parseNonNegativeMoney(
  value: unknown,
  field: string,
  fractionDigits: number,
  defaultZero = true,
): number {
  if (value === undefined || value === null || value === '') {
    if (defaultZero) return 0;
  }
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || num < 0 || num > 10_000_000) {
    throw new TimeclockServiceError(
      400,
      `${field} must be a non-negative number up to 10,000,000`,
      'invalid_amount',
    );
  }
  return roundCurrency(num, fractionDigits);
}

export function createPayrollPayment(input: {
  userId: unknown;
  periodStart: unknown;
  periodEnd: unknown;
  basePay?: unknown;
  bonusAmount?: unknown;
  deductionAmount?: unknown;
  paymentMethod?: unknown;
  notes?: unknown;
  actorUserId: string;
}): PayrollPaymentRecord {
  const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
  if (!userId) {
    throw new TimeclockServiceError(400, 'user_id is required', 'user_id_required');
  }
  const ctx = resolveStoreTimeclockContext();
  const { from: periodStart, to: periodEnd } = normalizeDateRange(
    input.periodStart,
    input.periodEnd,
    ctx.business_date,
  );
  const paymentMethod =
    input.paymentMethod === undefined || input.paymentMethod === null || input.paymentMethod === ''
      ? 'cash'
      : String(input.paymentMethod);
  if (!['cash', 'bank_transfer', 'other'].includes(paymentMethod)) {
    throw new TimeclockServiceError(
      400,
      'payment_method must be one of: cash, bank_transfer, other',
      'invalid_payment_method',
    );
  }
  const notes = normalizeOptionalNotes(input.notes);
  const bonusAmount = parseNonNegativeMoney(
    input.bonusAmount,
    'bonus_amount',
    ctx.currency_fraction_digits,
  );
  const deductionAmount = parseNonNegativeMoney(
    input.deductionAmount,
    'deduction_amount',
    ctx.currency_fraction_digits,
  );

  const db = getDatabase();
  const paymentId = withTxn(() => {
    const user = db
      .prepare('SELECT id, hourly_rate FROM users WHERE id = ?')
      .get(userId) as { id: string; hourly_rate: number | null } | undefined;
    if (!user) {
      throw new TimeclockServiceError(404, 'Staff member not found', 'staff_not_found');
    }

    const attRow = db
      .prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN status = 'closed' THEN worked_minutes ELSE 0 END), 0) AS worked_minutes,
          COALESCE(SUM(CASE WHEN status != 'voided' THEN late_minutes ELSE 0 END), 0) AS late_minutes,
          COALESCE(SUM(CASE WHEN status = 'closed' THEN pay_amount ELSE 0 END), 0) AS gross_pay
        FROM staff_attendance_logs
        WHERE user_id = ? AND business_date >= ? AND business_date <= ? AND status != 'voided'
      `)
      .get(userId, periodStart, periodEnd) as {
      worked_minutes: number;
      late_minutes: number;
      gross_pay: number;
    };

    const existingPaidRow = db
      .prepare(`
        SELECT COALESCE(SUM(base_pay), 0) AS paid_base
        FROM staff_payroll_payments
        WHERE user_id = ? AND status = 'paid' AND period_start <= ? AND period_end >= ?
      `)
      .get(userId, periodEnd, periodStart) as { paid_base: number };

    const grossPay = roundCurrency(attRow.gross_pay ?? 0, ctx.currency_fraction_digits);
    const alreadyPaid = roundCurrency(existingPaidRow.paid_base ?? 0, ctx.currency_fraction_digits);
    const defaultBasePay = Math.max(
      0,
      roundCurrency(new Decimal(grossPay).minus(alreadyPaid), ctx.currency_fraction_digits),
    );

    const basePay =
      input.basePay !== undefined && input.basePay !== null && String(input.basePay).trim() !== ''
        ? parseNonNegativeMoney(input.basePay, 'base_pay', ctx.currency_fraction_digits, false)
        : defaultBasePay;

    const netPayDecimal = new Decimal(basePay).plus(bonusAmount).minus(deductionAmount);
    if (netPayDecimal.lt(0)) {
      throw new TimeclockServiceError(
        400,
        'Deduction cannot exceed base pay plus bonus',
        'deduction_exceeds_pay',
      );
    }
    const netPay = roundCurrency(netPayDecimal, ctx.currency_fraction_digits);
    if (basePay === 0 && bonusAmount === 0 && netPay === 0) {
      throw new TimeclockServiceError(
        400,
        'Nothing is owed for this period; enter a base pay or bonus amount',
        'nothing_to_pay',
      );
    }

    const id = randomUUID();
    const ts = now();
    db.prepare(`
      INSERT INTO staff_payroll_payments (
        id, user_id, period_start, period_end,
        worked_minutes, late_minutes, hourly_rate,
        base_pay, bonus_amount, deduction_amount, net_pay,
        currency_code, payment_method, notes, status,
        paid_at, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?)
    `).run(
      id,
      userId,
      periodStart,
      periodEnd,
      Number(attRow.worked_minutes ?? 0),
      Number(attRow.late_minutes ?? 0),
      Number(user.hourly_rate ?? 0),
      basePay,
      bonusAmount,
      deductionAmount,
      netPay,
      ctx.currency_code,
      paymentMethod,
      notes,
      ts,
      input.actorUserId,
      ts,
      ts,
    );

    return id;
  });

  const created = db
    .prepare(`
      SELECT
        pay.*,
        u.name AS staff_name,
        u.role AS staff_role,
        actor.name AS created_by_name
      FROM staff_payroll_payments pay
      JOIN users u ON u.id = pay.user_id
      LEFT JOIN users actor ON actor.id = pay.created_by
      WHERE pay.id = ?
    `)
    .get(paymentId) as PayrollPaymentRecord | undefined;

  if (!created) {
    throw new TimeclockServiceError(500, 'Payroll payment could not be loaded', 'internal_error');
  }
  return created;
}

export function voidPayrollPayment(
  id: string,
  reasonInput: unknown,
  actorUserId: string,
): PayrollPaymentRecord {
  const reason = normalizeOptionalNotes(reasonInput);
  if (!reason) {
    throw new TimeclockServiceError(
      400,
      'reason is required to void a payroll payment',
      'void_reason_required',
    );
  }

  const db = getDatabase();
  withTxn(() => {
    const existing = db
      .prepare('SELECT id, status FROM staff_payroll_payments WHERE id = ?')
      .get(id) as { id: string; status: PayrollPaymentStatus } | undefined;
    if (!existing) {
      throw new TimeclockServiceError(404, 'Payroll payment not found', 'payment_not_found');
    }
    if (existing.status === 'voided') {
      throw new TimeclockServiceError(409, 'Payroll payment is already voided', 'already_voided');
    }
    const ts = now();
    db.prepare(`
      UPDATE staff_payroll_payments SET
        status = 'voided',
        voided_at = ?,
        voided_by = ?,
        void_reason = ?,
        updated_at = ?
      WHERE id = ?
    `).run(ts, actorUserId, reason, ts, id);
  });

  const updated = db
    .prepare(`
      SELECT
        pay.*,
        u.name AS staff_name,
        u.role AS staff_role,
        actor.name AS created_by_name
      FROM staff_payroll_payments pay
      JOIN users u ON u.id = pay.user_id
      LEFT JOIN users actor ON actor.id = pay.created_by
      WHERE pay.id = ?
    `)
    .get(id) as PayrollPaymentRecord | undefined;

  if (!updated) {
    throw new TimeclockServiceError(500, 'Payroll payment could not be loaded', 'internal_error');
  }
  return updated;
}
