/**
 * Multi-shift day aggregation & day-close workflow test.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/day-shifts-aggregation.test.ts
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-day-shifts-agg-'));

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

process.env.JWT_SECRET = 'test-secret-day-shifts-agg';

const express = require('express');
const expressRateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const {
  initDatabase,
  getDatabase,
  closeDatabase,
  now,
  localDateInTimezone,
} = require('../main/db');
const { getJWTSecret } = require('../main/routes/auth');
const { cashSessionRoutes } = require('../main/routes/cash-sessions');
const { cashClosureRoutes } = require('../main/routes/cash-closures');
const { businessDayRoutes } = require('../main/routes/business-days');
const { reportRoutes } = require('../main/routes/reports');

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ ${message}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, message: string) {
  if (actual === expected) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(
      `  ✗ ${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
    );
  }
}

async function main() {
  console.log('Multi-shift day aggregation & day-close workflow');
  console.log('='.repeat(55));

  initDatabase();
  const db = getDatabase();

  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('country', 'EG', ?) ON CONFLICT(key) DO UPDATE SET value='EG', updated_at=excluded.updated_at`,
  ).run(now());
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('currency', 'EGP', ?) ON CONFLICT(key) DO UPDATE SET value='EGP', updated_at=excluded.updated_at`,
  ).run(now());
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('timezone', 'UTC', ?) ON CONFLICT(key) DO UPDATE SET value='UTC', updated_at=excluded.updated_at`,
  ).run(now());
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('business_day_start_time', '00:00', ?) ON CONFLICT(key) DO UPDATE SET value='00:00', updated_at=excluded.updated_at`,
  ).run(now());

  const hash = bcrypt.hashSync('pw', 10);
  for (const [id, name, email, role] of [
    ['owner-agg', 'Owner', 'owner-agg@test.local', 'owner'],
    ['cashier-1', 'Cashier One', 'c1@test.local', 'cashier'],
    ['cashier-2', 'Cashier Two', 'c2@test.local', 'cashier'],
  ] as const) {
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(id, name, email, hash, role, now(), now());
  }

  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use((req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer '))
      return res.status(401).json({ error: 'Authentication required' });
    try {
      req.user = jwt.verify(authHeader.split(' ')[1], getJWTSecret());
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
    }
  });
  app.use('/api/cash-sessions', cashSessionRoutes);
  app.use('/api/cash-closures', cashClosureRoutes);
  app.use('/api/business-days', businessDayRoutes);
  app.use('/api/reports', reportRoutes);

  const token = (userId: string, email: string, role: string) =>
    jwt.sign({ userId, email, role }, getJWTSecret(), { expiresIn: '1h' });
  const ownerToken = token('owner-agg', 'owner-agg@test.local', 'owner');
  const cashier1Token = token('cashier-1', 'c1@test.local', 'cashier');
  const cashier2Token = token('cashier-2', 'c2@test.local', 'cashier');

  const today = localDateInTimezone(new Date(), 'UTC', '00:00');

  const seedPaidBill = (opts: {
    orderNumber: string;
    billNumber: string;
    userId: string;
    method: 'cash' | 'card';
    amount: number;
    sessionId: number;
  }) => {
    const ts = now();
    const orderRes = db
      .prepare(
        `INSERT INTO orders (order_number, status, total, subtotal, tax_amount, user_id, created_at, updated_at)
         VALUES (?, 'completed', ?, ?, 0, ?, ?, ?)`,
      )
      .run(opts.orderNumber, opts.amount, opts.amount, opts.userId, ts, ts);
    const paymentDetails = JSON.stringify([
      {
        method: opts.method,
        amount: opts.amount,
        timestamp: ts,
        cash_session_id: opts.sessionId,
      },
    ]);
    db.prepare(
      `INSERT INTO bills (bill_number, order_id, total, subtotal, tax_amount, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, 0, 'paid', ?, ?, ?, ?)`,
    ).run(
      opts.billNumber,
      Number(orderRes.lastInsertRowid),
      opts.amount,
      opts.amount,
      opts.amount,
      paymentDetails,
      ts,
      ts,
      ts,
    );
  };

  // 1. Open Shift 1 (Cashier One, float 100 EGP = 10000 cents)
  const open1 = await request(app)
    .post('/api/cash-sessions/open')
    .set('Authorization', `Bearer ${cashier1Token}`)
    .send({ opening_float_cents: 10000 });
  assertEqual(open1.status, 200, 'Shift 1 opens cleanly (200)');
  const shift1Id = open1.body.id;

  seedPaidBill({
    orderNumber: 'ORD-S1-1',
    billNumber: 'INV-S1-1',
    userId: 'cashier-1',
    method: 'cash',
    amount: 200,
    sessionId: shift1Id,
  });
  seedPaidBill({
    orderNumber: 'ORD-S1-2',
    billNumber: 'INV-S1-2',
    userId: 'cashier-1',
    method: 'card',
    amount: 150,
    sessionId: shift1Id,
  });

  // Check close-preview includes full live shift summary
  const preview1 = await request(app)
    .get('/api/cash-sessions/current/close-preview')
    .set('Authorization', `Bearer ${cashier1Token}`);
  assertEqual(preview1.status, 200, 'Shift 1 close-preview returns 200');
  assertEqual(preview1.body?.summary?.bill_count, 2, 'Shift 1 preview bill_count = 2');
  assertEqual(
    preview1.body?.summary?.gross_collected_cents,
    35000,
    'Shift 1 preview gross = 35000 cents',
  );
  assertEqual(
    preview1.body?.summary?.expected_cash_cents,
    30000,
    'Shift 1 preview expected cash = 10000 + 20000',
  );

  // Close Shift 1 (counted 300 EGP = 30000 cents, variance 0)
  const close1 = await request(app)
    .post(`/api/cash-sessions/${shift1Id}/close`)
    .set('Authorization', `Bearer ${cashier1Token}`)
    .send({ counted_cash_cents: 30000, notes: 'Morning shift done' });
  assertEqual(close1.status, 200, 'Shift 1 closes cleanly (200)');
  assertEqual(close1.body?.variance_cents, 0, 'Shift 1 variance = 0');
  assertEqual(close1.body?.bill_count, 2, 'Shift 1 close returns bill_count = 2');
  assertEqual(close1.body?.net_collected_cents, 35000, 'Shift 1 close returns net = 35000');
  assert(close1.body?.z_number > 0, 'Shift 1 close returns z_number');

  // 2. Open Shift 2 (Cashier Two, float 0)
  const open2 = await request(app)
    .post('/api/cash-sessions/open')
    .set('Authorization', `Bearer ${cashier2Token}`)
    .send({ opening_float_cents: 0 });
  assertEqual(open2.status, 200, 'Shift 2 opens cleanly on same day (200)');
  const shift2Id = open2.body.id;

  seedPaidBill({
    orderNumber: 'ORD-S2-1',
    billNumber: 'INV-S2-1',
    userId: 'cashier-2',
    method: 'cash',
    amount: 400,
    sessionId: shift2Id,
  });

  // Check day-summary while Shift 2 is open
  const summaryMidDay = await request(app)
    .get(`/api/cash-sessions/day-summary?date=${today}`)
    .set('Authorization', `Bearer ${ownerToken}`);
  assertEqual(summaryMidDay.status, 200, 'day-summary returns 200');
  assertEqual(summaryMidDay.body?.day_closed, false, 'day_closed is false before day close');
  assertEqual(
    summaryMidDay.body?.shifts?.length,
    2,
    'day-summary returns both Shift 1 and Shift 2',
  );
  assertEqual(summaryMidDay.body?.summary?.closed_shifts, 1, '1 closed shift mid-day');
  assertEqual(summaryMidDay.body?.summary?.open_shifts, 1, '1 open shift mid-day');
  assertEqual(
    summaryMidDay.body?.summary?.total_bill_count,
    3,
    'aggregated bill count across both shifts = 3',
  );
  assertEqual(
    summaryMidDay.body?.summary?.total_net_collected_cents,
    75000,
    'aggregated net across both shifts = 75000',
  );

  // Check x-report surfaces blocking shift + both shifts
  const xBlocked = await request(app)
    .get(`/api/reports/x-report?date=${today}`)
    .set('Authorization', `Bearer ${ownerToken}`);
  assertEqual(xBlocked.status, 200, 'x-report returns 200');
  assertEqual(
    xBlocked.body?.xReport?.blockingOpenShift?.id,
    shift2Id,
    'x-report flags Shift 2 as blocking',
  );
  assertEqual(xBlocked.body?.xReport?.dayShifts?.length, 2, 'x-report includes both dayShifts');

  // Close Shift 2 (counted 390 EGP = 39000 cents, variance -1000)
  const close2 = await request(app)
    .post(`/api/cash-sessions/${shift2Id}/close`)
    .set('Authorization', `Bearer ${cashier2Token}`)
    .send({ counted_cash_cents: 39000, notes: 'Evening shift done' });
  assertEqual(close2.status, 200, 'Shift 2 closes cleanly (200)');
  assertEqual(close2.body?.variance_cents, -1000, 'Shift 2 variance = -1000');

  // 3. Close the Day (opening float 10000 mirrored from Shift 1, counted 69000 = 30000 + 39000)
  const dayClose = await request(app)
    .post('/api/cash-closures')
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({
      business_date: today,
      opening_float_cents: 10000,
      counted_cash_cents: 69000,
      notes: 'Full day aggregated close',
    });
  assertEqual(dayClose.status, 201, `day close succeeds (201, got ${dayClose.status})`);
  assertEqual(dayClose.body?.zReport?.bill_count, 3, 'Day Z bill_count = 3');
  assertEqual(dayClose.body?.zReport?.gross_collected_cents, 75000, 'Day Z gross = 75000');
  assertEqual(
    dayClose.body?.zReport?.expected_cash_cents,
    70000,
    'Day Z expected cash = 10000 + 20000 + 40000',
  );
  assertEqual(dayClose.body?.zReport?.variance_cents, -1000, 'Day Z variance = -1000');
  assertEqual(dayClose.body?.dayShifts?.length, 2, 'Day close returns 2 shift details');
  assertEqual(
    dayClose.body?.dayShiftsSummary?.closed_shifts,
    2,
    'Day close summary shows 2 closed shifts',
  );
  assertEqual(
    dayClose.body?.dayShiftsSummary?.total_counted_cash_cents,
    69000,
    'Aggregated counted cash = 69000',
  );

  // 4. GET z-report returns dayShifts & dayShiftsSummary without mutating zReport keys
  const zGet = await request(app)
    .get(`/api/reports/z-report?date=${today}`)
    .set('Authorization', `Bearer ${ownerToken}`);
  assertEqual(zGet.status, 200, 'GET z-report returns 200');
  assertEqual(zGet.body?.dayShifts?.length, 2, 'GET z-report includes 2 dayShifts');
  assertEqual(
    zGet.body?.dayShifts?.[0]?.opened_by_name,
    'Cashier One',
    'Shift 1 operator preserved',
  );
  assertEqual(
    zGet.body?.dayShifts?.[1]?.opened_by_name,
    'Cashier Two',
    'Shift 2 operator preserved',
  );
  assertEqual(
    zGet.body?.dayShiftsSummary?.total_net_collected_cents,
    75000,
    'GET z-report summary net = 75000',
  );

  // 5. day-summary now reports day_closed = true
  const summaryClosed = await request(app)
    .get(`/api/cash-sessions/day-summary?date=${today}`)
    .set('Authorization', `Bearer ${ownerToken}`);
  assertEqual(summaryClosed.body?.day_closed, true, 'day-summary reports day_closed = true');
  assertEqual(
    summaryClosed.body?.day_z_number,
    dayClose.body.zReport.z_number,
    'day-summary carries day_z_number',
  );

  // 6. Exports include shift breakdown
  const htmlExport = await request(app)
    .get(`/api/reports/z-report/export?date=${today}&format=html`)
    .set('Authorization', `Bearer ${ownerToken}`);
  assertEqual(htmlExport.status, 200, 'HTML Z export returns 200');
  assert(
    htmlExport.text.includes('data-section="shifts"') &&
      htmlExport.text.includes('Cashier One') &&
      htmlExport.text.includes('Cashier Two'),
    'HTML Z export includes shifts breakdown with both cashiers',
  );

  const csvExport = await request(app)
    .get(`/api/reports/z-report/export?date=${today}&format=csv`)
    .set('Authorization', `Bearer ${ownerToken}`);
  assertEqual(csvExport.status, 200, 'CSV Z export returns 200');
  assert(
    csvExport.text.includes('Shift #1') && csvExport.text.includes('Shift #2'),
    'CSV Z export includes Shift #1 and Shift #2',
  );

  // 7. Opening a new shift on the closed day is rejected with 409
  const open3 = await request(app)
    .post('/api/cash-sessions/open')
    .set('Authorization', `Bearer ${cashier1Token}`)
    .send({ opening_float_cents: 0 });
  assertEqual(open3.status, 409, 'Opening shift on closed day returns 409');

  // 8. Manual business-day float behavior + perStaffShifts stale auto-close isolation + closed expected summary
  assertEqual(
    dayClose.body?.dayShiftsSummary?.total_closed_expected_cash_cents,
    70000,
    'Day summary exposes total_closed_expected_cash_cents = 70000',
  );
  // Clear closed marker cleanly in FK order so we can verify manual business-day float workflows
  db.prepare(`UPDATE cash_sessions SET closure_id = NULL, business_day_id = NULL`).run();
  db.prepare(`UPDATE business_days SET closure_id = NULL`).run();
  db.prepare(`DELETE FROM cash_drawer_movements`).run();
  db.prepare(`DELETE FROM bills`).run();
  db.prepare(`DELETE FROM orders`).run();
  db.prepare(`DELETE FROM cash_sessions`).run();
  db.prepare(`DELETE FROM business_days`).run();
  db.prepare(`DELETE FROM cash_closures`).run();

  // Case 8a: day opening_float_cents = 0 lets shift opening_float = 10000 carry expected cash to day close
  const bdayZeroOpen = await request(app)
    .post('/api/business-days/open')
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ opening_float_cents: 0, notes: 'Zero day float' });
  assertEqual(bdayZeroOpen.status, 201, 'Business day opens with 0 manual float');
  const bdayZeroId = bdayZeroOpen.body.day.id;

  const shiftInZeroDay = await request(app)
    .post('/api/cash-sessions/open')
    .set('Authorization', `Bearer ${cashier1Token}`)
    .send({ opening_float_cents: 10000 });
  assertEqual(
    shiftInZeroDay.status,
    200,
    'Shift opens inside zero-float business day with 10000 float',
  );
  const shiftInZeroDayId = shiftInZeroDay.body.id;
  seedPaidBill({
    orderNumber: 'ORD-BD-01',
    billNumber: 'BILL-BD-01',
    userId: 'cashier-1',
    method: 'cash',
    amount: 50,
    sessionId: shiftInZeroDayId,
  });
  const closeShiftZeroDay = await request(app)
    .post(`/api/cash-sessions/${shiftInZeroDayId}/close`)
    .set('Authorization', `Bearer ${cashier1Token}`)
    .send({ counted_cash_cents: 15000 });
  assertEqual(closeShiftZeroDay.status, 200, 'Shift inside zero-float day closes cleanly');

  const closeBdayZero = await request(app)
    .post(`/api/business-days/${bdayZeroId}/close`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ counted_cash_cents: 15000 });
  assertEqual(closeBdayZero.status, 201, 'Zero-float business day closes cleanly');
  assertEqual(
    closeBdayZero.body?.zReport?.expected_cash_cents,
    15000,
    'Day with 0 manual float includes shift float + cash sales = 15000',
  );
  assertEqual(
    closeBdayZero.body?.zReport?.variance_cents,
    0,
    'Zero-float business day variance = 0',
  );

  // Case 8b: perStaffShifts=true isolates stale session auto-close to opened_by = current user
  await new Promise((r) => setTimeout(r, 1100));
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('one_shift_per_staff', 'true', ?)
     ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = excluded.updated_at`,
  ).run(now());
  const bdayTwo = await request(app)
    .post('/api/business-days/open')
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ opening_float_cents: 8000 });
  assertEqual(bdayTwo.status, 201, 'Second business day opens with manual float 8000');
  const stalePast = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  db.prepare(
    `INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status, business_day_id)
     VALUES ('cashier-2', 'Cashier Two', ?, 0, 'open', ?)`,
  ).run(stalePast, bdayTwo.body.day.id);

  const c1OpenWhileC2Stale = await request(app)
    .post('/api/cash-sessions/open')
    .set('Authorization', `Bearer ${cashier1Token}`)
    .send({ opening_float_cents: 10000 });
  assertEqual(c1OpenWhileC2Stale.status, 200, 'Cashier 1 opens shift under per-staff mode');
  const c2SessionStillOpen = db
    .prepare(
      `SELECT status FROM cash_sessions WHERE opened_by = 'cashier-2' AND business_day_id = ?`,
    )
    .get(bdayTwo.body.day.id) as { status: string };
  assertEqual(
    c2SessionStillOpen.status,
    'open',
    'Opening shift as Cashier 1 does not auto-close Cashier 2 stale session',
  );

  // Close both shifts and verify manual day opening float (8000) is NOT double-counted with shift float (10000)
  await request(app)
    .post(`/api/cash-sessions/${c1OpenWhileC2Stale.body.id}/close`)
    .set('Authorization', `Bearer ${cashier1Token}`)
    .send({ counted_cash_cents: 10000 });
  const c2OpenRow = db
    .prepare(`SELECT id FROM cash_sessions WHERE opened_by = 'cashier-2' AND business_day_id = ?`)
    .get(bdayTwo.body.day.id) as { id: number };
  await request(app)
    .post(`/api/cash-sessions/${c2OpenRow.id}/close`)
    .set('Authorization', `Bearer ${cashier2Token}`)
    .send({ counted_cash_cents: 0 });
  const closeBdayTwo = await request(app)
    .post(`/api/business-days/${bdayTwo.body.day.id}/close`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ counted_cash_cents: 8000 });
  assertEqual(closeBdayTwo.status, 201, 'Second business day closes cleanly');
  assertEqual(
    closeBdayTwo.body?.zReport?.expected_cash_cents,
    8000,
    'Manual day opening float (8000) excludes shift float movement (no double count)',
  );

  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });

  console.log('='.repeat(55));
  console.log(`Passed: ${passed}, Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  try {
    closeDatabase();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
