/**
 * Supabase Cloud Sync & Outbox Tests
 *
 * Usage: node tests/run-electron-node-test.cjs tests/supabase-sync.test.ts
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import express from 'express';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-supabase-sync-'));

Module._load = function (request: string, _parent: unknown, _isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (v: string) => Buffer.from(v, 'utf8'),
        decryptString: (b: Buffer) => b.toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-supabase-sync';

const { initDatabase, getDatabase, closeDatabase, now } =
  require('../main/db') as typeof import('../main/db');
const { runHealthCheck } =
  require('../main/services/schema-health') as typeof import('../main/services/schema-health');
const { supabaseSync } =
  require('../main/services/supabase-sync') as typeof import('../main/services/supabase-sync');
const { databaseRoutes } =
  require('../main/routes/database') as typeof import('../main/routes/database');

async function startMockIngestServer() {
  const receivedBatches: any[] = [];
  let failNext = false;
  let onRequestHook: (() => void) | null = null;
  let rejectedIdsNext: number[] = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (onRequestHook) {
        const hook = onRequestHook;
        onRequestHook = null;
        hook();
      }
      if (failNext) {
        failNext = false;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Simulated server outage' }));
        return;
      }
      const parsed = JSON.parse(body || '{}');
      receivedBatches.push({
        url: req.url,
        headers: req.headers,
        body: parsed,
      });
      if (parsed.ping) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            store_id: req.headers['x-store-id'],
            store_name: 'Mock Mazag Cafe',
            server_time: new Date().toISOString(),
          }),
        );
        return;
      }
      const rejectedSet = new Set(rejectedIdsNext);
      rejectedIdsNext = [];
      const allIds = Array.isArray(parsed.mutations)
        ? parsed.mutations.map((m: any) => m.outbox_id).filter((id: any) => typeof id === 'number')
        : [];
      const appliedIds = allIds.filter((id: number) => !rejectedSet.has(id));
      const rejectedIds = allIds
        .filter((id: number) => rejectedSet.has(id))
        .map((id: number) => ({ outbox_id: id, reason: 'mock_rejected' }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          applied_ids: appliedIds,
          rejected_ids: rejectedIds,
          server_time: new Date().toISOString(),
        }),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    receivedBatches,
    setFailNext: (v: boolean) => {
      failNext = v;
    },
    setRejectedOutboxIdsNext: (ids: number[]) => {
      rejectedIdsNext = ids;
    },
    setOnRequestHook: (fn: (() => void) | null) => {
      onRequestHook = fn;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function run() {
  const mock = await startMockIngestServer();
  try {
    initDatabase();
    const db = getDatabase();

    // 1. Schema health check must report 0 findings with migration v128
    const health = runHealthCheck();
    assert.equal(
      health.findings.length,
      0,
      `Expected 0 schema health findings, got: ${JSON.stringify(health.findings)}`,
    );

    // Seed owner + historical data BEFORE enabling sync
    const ownerId = 'owner-1';
    const ts = now();
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
       VALUES (?, 'Owner One', 'owner@mazag.test', 'secret-hash', 'owner', 'pin-secret', 1, ?, ?)`,
    ).run(ownerId, ts, ts);
    db.prepare(
      `INSERT INTO categories (id, name, sort_order, is_active, created_at, updated_at)
       VALUES ('cat-1', 'Coffee', 1, 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO products (id, category_id, name, price, cost, stock_quantity, is_active, created_at, updated_at)
       VALUES ('prod-1', 'cat-1', 'Espresso', 45, 12, 50, 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO tables (id, number, capacity, status, floor, is_active, created_at, updated_at)
       VALUES ('tbl-1', 'T1', 4, 'available', 'Ground', 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO customers (id, name, phone, is_active, created_at, updated_at)
       VALUES ('cust-1', 'Ahmed Ali', '+201001234567', 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO supplies (id, name, base_unit, stock_quantity, created_at, updated_at)
       VALUES ('sup-1', 'Coffee Beans', 'g', 1000, ?, ?)`,
    ).run(ts, ts);

    // While sync is disabled, outbox must stay empty
    const preCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM supabase_sync_outbox').get() as { cnt: number }
    ).cnt;
    assert.equal(preCount, 0, 'Outbox must remain empty while sync is disabled');

    // 2. Configure & enable sync -> triggers initial backfill
    const storeId = '11111111-1111-4111-8111-111111111111';
    const statusAfterConfig = supabaseSync.updateConfig({
      enabled: true,
      supabase_url: mock.baseUrl,
      store_id: storeId,
      sync_token: 'super-secret-sync-token',
    });
    assert.equal(statusAfterConfig.enabled, true);
    assert.equal(statusAfterConfig.configured, true);
    assert.equal(statusAfterConfig.has_token, true);
    assert.ok(
      statusAfterConfig.pending_count >= 5,
      'Backfill must queue existing historical records',
    );

    // Test connection ping
    const pingRes = await supabaseSync.testConnection();
    assert.equal(pingRes.ok, true);
    assert.equal(pingRes.store_id, storeId);

    // Flush backfill
    await supabaseSync.syncNow();
    const afterBackfill = supabaseSync.getStatus();
    assert.equal(afterBackfill.pending_count, 0);
    assert.equal(afterBackfill.failed_count, 0);
    assert.equal(afterBackfill.initial_backfill_done, true);
    assert.ok(afterBackfill.last_sync_at);

    // Inspect flushed payloads: must include staff/products/tables/customers WITHOUT secrets or stock_quantity
    const allMutations = mock.receivedBatches.flatMap((b) => b.body.mutations || []);
    const staffMut = allMutations.find(
      (m: any) => m.entity_type === 'staff' && m.entity_id === ownerId,
    );
    assert.ok(staffMut, 'Staff row must be synced');
    assert.equal(staffMut.row.password, undefined, 'Staff password must never be synced');
    assert.equal(staffMut.row.pin_hash, undefined, 'Staff pin_hash must never be synced');
    assert.equal(staffMut.row.hourly_rate, undefined, 'Staff hourly_rate must never be synced');

    const prodMut = allMutations.find(
      (m: any) => m.entity_type === 'products' && m.entity_id === 'prod-1',
    );
    assert.ok(prodMut, 'Product row must be synced');
    assert.equal(
      prodMut.row.stock_quantity,
      undefined,
      'Product stock_quantity must never be synced',
    );

    const custMut = allMutations.find(
      (m: any) => m.entity_type === 'customers' && m.entity_id === 'cust-1',
    );
    assert.ok(custMut, 'Customer row must be synced');
    assert.equal(custMut.row.phone, '+201001234567');

    // 3. Excluded tables & excluded columns must NEVER trigger outbox rows
    db.prepare(
      `INSERT INTO inventory_movements (product_id, quantity_delta, movement_type, reason, actor_user_id, stock_after, created_at)
       VALUES ('prod-1', -1, 'sale', 'test', ?, 49, ?)`,
    ).run(ownerId, ts);
    db.prepare(`UPDATE products SET stock_quantity = 49 WHERE id = 'prod-1'`).run();
    db.prepare(`UPDATE users SET password = 'new-password', hourly_rate = 99 WHERE id = ?`).run(
      ownerId,
    );
    db.prepare(
      `INSERT INTO staff_attendance_logs (id, user_id, business_date, clock_in_at, status)
       VALUES ('att-1', ?, '2026-12-01', ?, 'open')`,
    ).run(ownerId, ts);
    db.prepare(
      `INSERT INTO staff_payroll_payments (id, user_id, period_start, period_end, net_pay, paid_at, created_by)
       VALUES ('pay-1', ?, '2026-11-01', '2026-11-30', 500, ?, ?)`,
    ).run(ownerId, ts, ownerId);

    assert.equal(
      (db.prepare('SELECT COUNT(*) AS cnt FROM supabase_sync_outbox').get() as { cnt: number }).cnt,
      0,
      'Excluded inventory/attendance/payroll/secret updates must not queue outbox entries',
    );

    // 4. Synced tables (orders, order_items, bills, tables, expenses) MUST trigger outbox rows
    const orderInfo = db
      .prepare(
        `INSERT INTO orders (order_number, table_id, customer_id, user_id, type, status, subtotal, total, created_at, updated_at)
         VALUES ('ORD-100', 'tbl-1', 'cust-1', ?, 'dine_in', 'pending', 45, 45, ?, ?)`,
      )
      .run(ownerId, ts, ts);
    db.prepare(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, created_at, updated_at)
       VALUES (?, 'prod-1', 'Espresso', 45, 1, 45, 45, 'pending', ?, ?)`,
    ).run(orderInfo.lastInsertRowid, ts, ts);
    db.prepare(`UPDATE tables SET status = 'occupied', updated_at = ? WHERE id = 'tbl-1'`).run(ts);
    db.prepare(
      `INSERT INTO expense_categories (id, name, name_key, is_active, created_by, updated_by, created_at, updated_at)
       VALUES ('ec-1', 'Utilities', 'utilities', 1, ?, ?, ?, ?)`,
    ).run(ownerId, ownerId, ts, ts);
    db.prepare(
      `INSERT INTO expenses (id, category_id, category_name, description, amount_minor, currency_code, incurred_on, created_by, created_at)
       VALUES ('exp-1', 'ec-1', 'Utilities', 'Electricity', 25000, 'EGP', '2026-12-01', ?, ?)`,
    ).run(ownerId, ts);

    const queuedTypes = (
      db.prepare('SELECT entity_type FROM supabase_sync_outbox').all() as Array<{
        entity_type: string;
      }>
    ).map((r) => r.entity_type);
    assert.ok(queuedTypes.includes('orders'));
    assert.ok(queuedTypes.includes('order_items'));
    assert.ok(queuedTypes.includes('tables'));
    assert.ok(queuedTypes.includes('expense_categories'));
    assert.ok(queuedTypes.includes('expenses'));

    // 4b. Verify readEntityRow SQL matches live schema for every synced entity type
    const allEntityTypes = [
      'staff',
      'categories',
      'products',
      'payment_methods',
      'customers',
      'tables',
      'orders',
      'order_items',
      'order_item_addons',
      'bills',
      'bill_items',
      'refunds',
      'cash_sessions',
      'cash_closures',
      'cash_drawer_movements',
      'expense_categories',
      'expenses',
      'expense_payments',
      'order_audit_log',
    ];
    for (const entityType of allEntityTypes) {
      assert.doesNotThrow(
        () =>
          (supabaseSync as any).readEntityRow(
            db,
            entityType,
            entityType === 'bill_items' ? '1:1' : '1',
          ),
        `readEntityRow failed for entity type ${entityType}`,
      );
    }

    // 5. Retry & backoff on 500 failure, then concurrent-edit preservation via change_seq
    mock.setFailNext(true);
    await supabaseSync.syncNow();
    const afterFail = supabaseSync.getStatus();
    assert.ok(afterFail.failed_count > 0, 'Failed sync must retain rows with failed status');
    assert.ok(afterFail.last_error, 'Last error must be recorded');

    // Concurrent edit during in-flight flush must NOT be lost
    mock.setOnRequestHook(() => {
      db.prepare(`UPDATE tables SET status = 'available', updated_at = ? WHERE id = 'tbl-1'`).run(
        now(),
      );
    });
    await supabaseSync.syncNow();
    const remainingAfterConcurrent = db
      .prepare(`SELECT entity_type, entity_id FROM supabase_sync_outbox`)
      .all() as Array<{ entity_type: string; entity_id: string }>;
    assert.equal(
      remainingAfterConcurrent.some((r) => r.entity_type === 'tables' && r.entity_id === 'tbl-1'),
      true,
      'Concurrently edited table row must remain queued for next flush',
    );
    await supabaseSync.syncNow();
    assert.equal(supabaseSync.getStatus().pending_count, 0);

    // 6. Offline mode blocks outbound requests
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('offline_mode', 'true', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(now());
    await assert.rejects(() => supabaseSync.testConnection(), /offline/i);
    await assert.rejects(() => supabaseSync.syncNow(), /offline/i);
    db.prepare(
      `UPDATE settings SET value = 'false', updated_at = ? WHERE key = 'offline_mode'`,
    ).run(now());

    // 7. Database export must redact supabase_sync_token and exclude supabase_sync_outbox
    const app = express();
    app.use((req, _res, next) => {
      (req as any).user = { userId: ownerId, role: 'owner' };
      next();
    });
    app.use('/api/db', databaseRoutes);
    const apiServer = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (apiServer.address() as { port: number }).port;
      const exportRes = await fetch(`http://127.0.0.1:${port}/api/db/export`);
      assert.equal(exportRes.status, 200);
      const exportJson = (await exportRes.json()) as { data: Record<string, any[]> };
      assert.equal(
        exportJson.data.supabase_sync_outbox,
        undefined,
        'Outbox table must be excluded from export',
      );
      const tokenRow = (exportJson.data.settings || []).find(
        (s: any) => s.key === 'supabase_sync_token',
      );
      assert.equal(
        tokenRow?.value,
        '[REDACTED]',
        'supabase_sync_token must be redacted from export',
      );
    } finally {
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }

    // 8. Token encryption-at-rest, IPv6 localhost URL validation, and rejected_ids retention
    const storedTokenRow = db
      .prepare(`SELECT value FROM settings WHERE key = 'supabase_sync_token'`)
      .get() as { value: string };
    assert.ok(
      storedTokenRow.value.startsWith('enc:v1:'),
      'supabase_sync_token must be stored encrypted with enc:v1: prefix',
    );
    const { normalizeSupabaseUrl } =
      require('../main/services/supabase-sync') as typeof import('../main/services/supabase-sync');
    assert.equal(
      normalizeSupabaseUrl('http://[::1]:54321/'),
      'http://[::1]:54321',
      'IPv6 loopback URL is recognized as local HTTP allowed URL',
    );

    db.prepare(`UPDATE categories SET name = 'Tea Updated', updated_at = ? WHERE id = 'cat-1'`).run(
      now(),
    );
    db.prepare(`UPDATE tables SET status = 'occupied', updated_at = ? WHERE id = 'tbl-1'`).run(
      now(),
    );
    const queuedPartial = db
      .prepare(`SELECT id, entity_type FROM supabase_sync_outbox ORDER BY id ASC`)
      .all() as Array<{ id: number; entity_type: string }>;
    const rejectedTarget = queuedPartial.find((r) => r.entity_type === 'tables');
    assert.ok(rejectedTarget, 'Expected table mutation in outbox');
    mock.setRejectedOutboxIdsNext([rejectedTarget!.id]);
    await supabaseSync.syncNow();
    const afterPartial = db
      .prepare(`SELECT id, status, last_error FROM supabase_sync_outbox`)
      .all() as Array<{ id: number; status: string; last_error: string | null }>;
    assert.equal(afterPartial.length, 1, 'Applied rows are deleted while rejected row is retained');
    assert.equal(afterPartial[0].id, rejectedTarget!.id);
    assert.equal(afterPartial[0].status, 'failed');
    assert.ok((afterPartial[0].last_error || '').includes('Rejected by cloud ingest validation'));

    console.log('ALL SUPABASE SYNC TESTS PASSED');
  } finally {
    await supabaseSync.shutdown();
    closeDatabase();
    await mock.close();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
