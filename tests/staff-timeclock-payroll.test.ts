/**
 * Staff PIN timeclock, lateness calculation, hourly payroll, and payout ledger tests.
 * Run: node tests/run-electron-node-test.cjs tests/staff-timeclock-payroll.test.ts
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-staff-timeclock-'));
process.env.FLO_AUTH_RATE_LIMIT_MAX = process.env.FLO_AUTH_RATE_LIMIT_MAX || '200';

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const {
  initTestDb,
  createApp,
  assertOrThrow,
  assertEqualOrThrow,
  assertIncludesOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { staffRoutes } = require('../main/routes/staff');
const { timeclockRoutes } = require('../main/routes/timeclock');
const { getJWTSecret } = require('../main/routes/auth');
const { clearLoginRateLimits } = require('../main/middleware/security');

function seedRegionalSettings(db: any) {
  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  upsert.run('country', 'EG', now());
  upsert.run('currency', 'EGP', now());
  upsert.run('timezone', 'Africa/Cairo', now());
  upsert.run('business_day_start_time', '00:00', now());
}

function seedUser(
  db: any,
  opts: {
    id: string;
    name: string;
    role: string;
    pin?: string | null;
    hourlyRate?: number;
    shiftStart?: string | null;
    shiftEnd?: string | null;
    graceMinutes?: number;
  },
) {
  const email = `${opts.id}@test.local`;
  db.prepare(`
    INSERT INTO users (
      id, name, email, password, role, pin_hash,
      hourly_rate, shift_start_time, shift_end_time, late_grace_minutes,
      is_active, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    opts.id,
    opts.name,
    email,
    bcrypt.hashSync('Testpass1', 10),
    opts.role,
    opts.pin ? bcrypt.hashSync(opts.pin, 10) : null,
    opts.hourlyRate ?? 0,
    opts.shiftStart ?? null,
    opts.shiftEnd ?? null,
    opts.graceMinutes ?? 0,
    now(),
    now(),
  );

  const token = jwt.sign({ userId: opts.id, email, role: opts.role }, getJWTSecret(), {
    expiresIn: '1h',
  });
  return { Authorization: `Bearer ${token}` };
}

async function main() {
  console.log('Staff Timeclock & Hourly Payroll Tests');
  console.log('='.repeat(60));

  try {
    const db = initTestDb();
    seedRegionalSettings(db);

    const ownerAuth = seedUser(db, {
      id: 'owner-tc',
      name: 'Owner User',
      role: 'owner',
      pin: '1111',
      hourlyRate: 120,
    });
    const managerAuth = seedUser(db, {
      id: 'manager-tc',
      name: 'Manager User',
      role: 'manager',
      pin: '2222',
      hourlyRate: 80,
    });
    const cashierAuth = seedUser(db, {
      id: 'cashier-tc',
      name: 'Cashier User',
      role: 'cashier',
      pin: '3333',
      hourlyRate: 40,
      shiftStart: '09:00',
      shiftEnd: '17:00',
      graceMinutes: 15,
    });
    const baristaAuth = seedUser(db, {
      id: 'barista-tc',
      name: 'Barista Ali',
      role: 'chef',
      pin: '4444',
      hourlyRate: 60,
      shiftStart: '09:00',
      shiftEnd: '17:00',
      graceMinutes: 15,
    });
    seedUser(db, {
      id: 'nopin-tc',
      name: 'No Pin Server',
      role: 'server',
      pin: null,
      hourlyRate: 35,
    });

    const app = createApp({
      '/api/staff': staffRoutes,
      '/api/timeclock': timeclockRoutes,
    });

    // ── 1. Schema checks ───────────────────────────────────────────────
    const userCols = db
      .prepare('PRAGMA table_info(users)')
      .all()
      .map((c: any) => c.name);
    for (const col of ['hourly_rate', 'shift_start_time', 'shift_end_time', 'late_grace_minutes']) {
      assertOrThrow(userCols.includes(col), `users.${col} exists`);
    }
    assertOrThrow(
      Boolean(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff_attendance_logs'")
          .get(),
      ),
      'staff_attendance_logs table exists',
    );
    assertOrThrow(
      Boolean(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff_payroll_payments'")
          .get(),
      ),
      'staff_payroll_payments table exists',
    );

    // ── 2. Staff compensation endpoints & permission checks ────────────
    let res = await request(app)
      .patch('/api/staff/barista-tc/compensation')
      .set(cashierAuth)
      .send({ hourly_rate: 99 });
    assertEqualOrThrow(res.status, 403, 'cashier cannot modify staff compensation');

    res = await request(app)
      .patch('/api/staff/owner-tc/compensation')
      .set(managerAuth)
      .send({ hourly_rate: 200 });
    assertEqualOrThrow(res.status, 403, 'manager cannot modify owner compensation');

    res = await request(app)
      .patch('/api/staff/barista-tc/compensation')
      .set(managerAuth)
      .send({ hourly_rate: -5 });
    assertEqualOrThrow(res.status, 400, 'negative hourly_rate rejected');

    res = await request(app)
      .patch('/api/staff/barista-tc/compensation')
      .set(managerAuth)
      .send({ shift_start_time: '25:00' });
    assertEqualOrThrow(res.status, 400, 'invalid shift_start_time rejected');

    res = await request(app)
      .patch('/api/staff/barista-tc/compensation')
      .set(managerAuth)
      .send({ late_grace_minutes: 300 });
    assertEqualOrThrow(res.status, 400, 'grace minutes > 240 rejected');

    res = await request(app)
      .patch('/api/staff/barista-tc/compensation')
      .set(managerAuth)
      .send({
        hourly_rate: 60,
        shift_start_time: '09:00',
        shift_end_time: '17:00',
        late_grace_minutes: 15,
      });
    assertEqualOrThrow(res.status, 200, 'manager can update operational staff compensation');
    assertEqualOrThrow(res.body.staff.hourly_rate, 60, 'hourly_rate persisted');

    // ── 3. Timeclock kiosk directory & wage privacy ────────────────────
    res = await request(app).get('/api/timeclock/staff').set(baristaAuth);
    assertEqualOrThrow(res.status, 200, 'chef/barista can list timeclock staff');
    const baristaDirectoryEntry = res.body.staff.find((s: any) => s.id === 'barista-tc');
    assertOrThrow(Boolean(baristaDirectoryEntry), 'barista listed in timeclock directory');
    assertOrThrow(
      !('hourly_rate' in baristaDirectoryEntry),
      'timeclock directory does not leak hourly_rate',
    );
    assertOrThrow(
      !('pin_hash' in baristaDirectoryEntry),
      'timeclock directory does not leak pin_hash',
    );

    // ── 4. PIN punch, wrong PIN lockout, and privacy ───────────────────
    res = await request(app)
      .post('/api/timeclock/punch')
      .set(cashierAuth)
      .send({ user_id: 'nopin-tc', pin: '1234' });
    assertEqualOrThrow(res.status, 400, 'punch fails cleanly when staff has no PIN');
    assertEqualOrThrow(res.body.code, 'pin_not_configured', 'returns pin_not_configured code');

    for (let attempt = 1; attempt <= 5; attempt++) {
      res = await request(app)
        .post('/api/timeclock/punch')
        .set(cashierAuth)
        .send({ user_id: 'barista-tc', pin: '9999' });
      assertEqualOrThrow(res.status, 401, `wrong PIN attempt ${attempt} returns 401`);
    }
    res = await request(app)
      .post('/api/timeclock/punch')
      .set(cashierAuth)
      .send({ user_id: 'barista-tc', pin: '4444' });
    assertEqualOrThrow(res.status, 429, '6th attempt locked out after 5 wrong PIN attempts');
    clearLoginRateLimits();

    res = await request(app)
      .post('/api/timeclock/punch')
      .set(cashierAuth)
      .send({ user_id: 'barista-tc', pin: '4444', action: 'clock_in', notes: 'Morning shift' });
    assertEqualOrThrow(res.status, 201, 'valid PIN clocks in');
    assertEqualOrThrow(res.body.action, 'clock_in', 'action is clock_in');
    assertEqualOrThrow(res.body.entry.status, 'open', 'entry starts open');
    assertOrThrow(
      !('pay_amount' in res.body.entry) && !('hourly_rate_snapshot' in res.body.entry),
      'cashier without staff.payroll.view does not receive wage fields on punch response',
    );

    res = await request(app)
      .post('/api/timeclock/punch')
      .set(cashierAuth)
      .send({ user_id: 'barista-tc', pin: '4444', action: 'clock_in' });
    assertEqualOrThrow(res.status, 409, 'duplicate explicit clock_in returns 409');
    assertEqualOrThrow(res.body.code, 'already_clocked_in', 'returns already_clocked_in code');

    res = await request(app)
      .post('/api/timeclock/punch')
      .set(ownerAuth)
      .send({ user_id: 'barista-tc', pin: '4444' });
    assertEqualOrThrow(res.status, 200, 'second auto punch clocks out');
    assertEqualOrThrow(res.body.action, 'clock_out', 'action is clock_out');
    assertEqualOrThrow(res.body.entry.status, 'closed', 'entry becomes closed');
    assertOrThrow('pay_amount' in res.body.entry, 'owner receives pay_amount on punch response');

    // Void that quick zero-minute punch so subsequent payroll numbers are exact
    const quickPunchId = res.body.entry.id;
    res = await request(app)
      .post(`/api/timeclock/logs/${quickPunchId}/void`)
      .set(ownerAuth)
      .send({});
    assertEqualOrThrow(res.status, 400, 'voiding attendance requires reason');
    res = await request(app)
      .post(`/api/timeclock/logs/${quickPunchId}/void`)
      .set(ownerAuth)
      .send({ reason: 'Test punch cleanup' });
    assertEqualOrThrow(res.status, 200, 'attendance log voided with reason');
    assertEqualOrThrow(res.body.entry.status, 'voided', 'voided status set');

    // ── 5. Lateness, grace period, early leave & hourly pay math ───────
    // Within 15m grace (09:10 -> 17:00 = 470m = 470.00 EGP at 60/hr)
    res = await request(app)
      .post('/api/timeclock/logs/manual')
      .set(managerAuth)
      .send({
        user_id: 'barista-tc',
        local_clock_in: '2026-11-10T09:10',
        local_clock_out: '2026-11-10T17:00',
        notes: 'Within grace period',
      });
    assertEqualOrThrow(res.status, 201, 'manual attendance within grace created');
    assertEqualOrThrow(res.body.entry.business_date, '2026-11-10', 'business_date matches Cairo day');
    assertEqualOrThrow(res.body.entry.late_minutes, 0, 'arriving within 15m grace has 0 late_minutes');
    assertEqualOrThrow(res.body.entry.early_leave_minutes, 0, 'leaving at 17:00 has 0 early leave');
    assertEqualOrThrow(res.body.entry.worked_minutes, 470, 'worked_minutes is 470');
    assertEqualOrThrow(res.body.entry.pay_amount, 470, 'pay_amount is 470 EGP');

    // Past 15m grace & left 20m early (09:25 -> 16:40 = 435m = 435.00 EGP at 60/hr)
    res = await request(app)
      .post('/api/timeclock/logs/manual')
      .set(managerAuth)
      .send({
        user_id: 'barista-tc',
        local_clock_in: '2026-11-11T09:25',
        local_clock_out: '2026-11-11T16:40',
      });
    assertEqualOrThrow(res.status, 201, 'late + early-leave attendance created');
    const editableLogId = res.body.entry.id;
    assertEqualOrThrow(res.body.entry.late_minutes, 25, 'late_minutes = 25 when past 15m grace');
    assertEqualOrThrow(res.body.entry.early_leave_minutes, 20, 'early_leave_minutes = 20');
    assertEqualOrThrow(res.body.entry.worked_minutes, 435, 'worked_minutes = 435');
    assertEqualOrThrow(res.body.entry.pay_amount, 435, 'pay_amount = 435 EGP');

    // Edit that entry to 09:00 -> 17:00 (480m = 480 EGP, 0 late, 0 early)
    res = await request(app)
      .put(`/api/timeclock/logs/${editableLogId}`)
      .set(managerAuth)
      .send({
        local_clock_in: '2026-11-11T09:00',
        local_clock_out: '2026-11-11T17:00',
        notes: 'Adjusted by manager',
      });
    assertEqualOrThrow(res.status, 200, 'attendance log edited cleanly');
    assertEqualOrThrow(res.body.entry.late_minutes, 0, 'edited late_minutes recalculated to 0');
    assertEqualOrThrow(res.body.entry.worked_minutes, 480, 'edited worked_minutes recalculated to 480');
    assertEqualOrThrow(res.body.entry.pay_amount, 480, 'edited pay_amount recalculated to 480');

    // Overnight shift check (20:00 -> 02:00, arrived 20:30 -> 30m late, worked 330m = 5.5h)
    await request(app)
      .patch('/api/staff/cashier-tc/compensation')
      .set(ownerAuth)
      .send({
        hourly_rate: 80,
        shift_start_time: '20:00',
        shift_end_time: '02:00',
        late_grace_minutes: 10,
      });
    res = await request(app)
      .post('/api/timeclock/logs/manual')
      .set(ownerAuth)
      .send({
        user_id: 'cashier-tc',
        local_clock_in: '2026-11-12T20:30',
        local_clock_out: '2026-11-13T02:00',
      });
    assertEqualOrThrow(res.status, 201, 'overnight shift attendance created');
    assertEqualOrThrow(res.body.entry.late_minutes, 30, 'overnight shift late_minutes = 30');
    assertEqualOrThrow(res.body.entry.early_leave_minutes, 0, 'overnight shift early_leave_minutes = 0');
    assertEqualOrThrow(res.body.entry.worked_minutes, 330, 'overnight shift worked_minutes = 330');
    assertEqualOrThrow(res.body.entry.pay_amount, 440, 'overnight shift pay = 5.5 * 80 = 440');

    // Rate snapshot immutability: raising barista rate to 100 must NOT alter Nov 10-11 shifts (470 + 480 = 950)
    await request(app)
      .patch('/api/staff/barista-tc/compensation')
      .set(ownerAuth)
      .send({ hourly_rate: 100 });

    // ── 6. Payroll summary, CSV export & payout ledger ─────────────────
    res = await request(app).get('/api/timeclock/payroll?from=2026-11-01&to=2026-11-30').set(cashierAuth);
    assertEqualOrThrow(res.status, 403, 'cashier cannot view payroll summary');

    res = await request(app).get('/api/timeclock/payroll?from=2026-11-01&to=2026-11-30').set(ownerAuth);
    assertEqualOrThrow(res.status, 200, 'owner can view payroll summary');
    const baristaPay = res.body.staff.find((s: any) => s.user_id === 'barista-tc');
    assertEqualOrThrow(baristaPay.closed_shifts_count, 2, 'barista has 2 closed shifts (voided excluded)');
    assertEqualOrThrow(baristaPay.total_worked_minutes, 950, 'barista total_worked_minutes = 950');
    assertEqualOrThrow(baristaPay.gross_pay, 950, 'barista gross_pay preserved at snapshot rate (950)');
    assertEqualOrThrow(baristaPay.remaining_due, 950, 'barista remaining_due = 950');

    res = await request(app)
      .get('/api/timeclock/payroll/export?from=2026-11-01&to=2026-11-30')
      .set(ownerAuth);
    assertEqualOrThrow(res.status, 200, 'payroll CSV export succeeds');
    assertIncludesOrThrow(res.text, 'Barista Ali', 'CSV includes staff name');
    assertIncludesOrThrow(res.text, '950', 'CSV includes gross pay');

    // Deduction > base + bonus fails
    res = await request(app)
      .post('/api/timeclock/payroll/payments')
      .set(ownerAuth)
      .send({
        user_id: 'barista-tc',
        period_start: '2026-11-01',
        period_end: '2026-11-30',
        bonus_amount: 50,
        deduction_amount: 1200,
      });
    assertEqualOrThrow(res.status, 400, 'deduction exceeding pay is rejected');

    // Valid payout with bonus & deduction
    res = await request(app)
      .post('/api/timeclock/payroll/payments')
      .set(ownerAuth)
      .send({
        user_id: 'barista-tc',
        period_start: '2026-11-01',
        period_end: '2026-11-30',
        bonus_amount: 100,
        deduction_amount: 50,
        payment_method: 'cash',
        notes: 'November settlement',
      });
    assertEqualOrThrow(res.status, 201, 'salary payout recorded');
    const paymentId = res.body.payment.id;
    assertEqualOrThrow(res.body.payment.base_pay, 950, 'base_pay = 950');
    assertEqualOrThrow(res.body.payment.net_pay, 1000, 'net_pay = 950 + 100 - 50 = 1000');

    res = await request(app).get('/api/timeclock/payroll?from=2026-11-01&to=2026-11-30').set(ownerAuth);
    const afterPayBarista = res.body.staff.find((s: any) => s.user_id === 'barista-tc');
    assertEqualOrThrow(afterPayBarista.remaining_due, 0, 'remaining_due becomes 0 after payout');
    assertEqualOrThrow(afterPayBarista.total_net_paid, 1000, 'total_net_paid = 1000');

    // Void payout restores remaining_due
    res = await request(app)
      .post(`/api/timeclock/payroll/payments/${paymentId}/void`)
      .set(ownerAuth)
      .send({ reason: 'Wrong payment method' });
    assertEqualOrThrow(res.status, 200, 'salary payout voided');
    assertEqualOrThrow(res.body.payment.status, 'voided', 'payout marked voided');

    res = await request(app).get('/api/timeclock/payroll?from=2026-11-01&to=2026-11-30').set(ownerAuth);
    const afterVoidBarista = res.body.staff.find((s: any) => s.user_id === 'barista-tc');
    assertEqualOrThrow(afterVoidBarista.remaining_due, 950, 'remaining_due restored to 950 after void');

    console.log('\n✅ All staff timeclock & hourly payroll tests passed!');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
