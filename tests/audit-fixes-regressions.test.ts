/**
 * Comprehensive regression tests covering audit fixes across backend settings,
 * HTTP payload limits, canonical loyalty wallet computation, profitability reports,
 * deleted/inactive catalog guards, multi-order/held-order table state transitions,
 * sparse DB JSON import, and negative tax-rate rejection.
 *
 * Run: node tests/run-electron-node-test.cjs tests/audit-fixes-regressions.test.ts
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import express from 'express';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-audit-regressions-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (v: string) => Buffer.from(`SAFE:${v}`, 'utf8'),
        decryptString: (b: Buffer) => {
          const text = b.toString('utf8');
          if (!text.startsWith('SAFE:')) throw new Error('Invalid encrypted payload');
          return text.slice('SAFE:'.length);
        },
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-audit-regressions';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  seedCategory,
  seedProduct,
  seedTable,
  api,
  assert,
  assertEqual,
  getResults,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { getCurrentSchemaVersion, localDateInTimezone } = require('../main/db');
const { requireAuth } = require('../main/server');
const { API_JSON_BODY_LIMIT, DEFAULT_API_JSON_BODY_LIMIT } = require('../main/http-limits');
const { settingsRoutes } = require('../main/routes/settings');
const { customerRoutes } = require('../main/routes/customers');
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { refundRoutes } = require('../main/routes/refunds');
const { reportRoutes } = require('../main/routes/reports');
const { tableRoutes } = require('../main/routes/tables');
const { heldOrderRoutes } = require('../main/routes/held-orders');
const { databaseRoutes } = require('../main/routes/database');
const {
  computeCustomerWalletBalance,
  computeCustomerWalletBalancesMap,
} = require('../main/services/loyalty');
const { TaxEngine } = require('../main/services/tax-engine');

async function main() {
  console.log('Audit Fixes Backend Regressions');
  console.log('='.repeat(55));

  const db = initTestDb();
  const { authHeader: ownerAuth } = seedOwnerUser(db);
  const { userId: managerId } = seedManagerUser(db);
  seedCategory(db, 'cat-audit', 'Audit Coffee');
  seedProduct(db, 'prod-audit-1', 'cat-audit', 'House Blend', 100);
  seedProduct(db, 'prod-audit-inactive', 'cat-audit', 'Disabled Drink', 60);
  db.prepare(`UPDATE products SET is_active = 0 WHERE id = 'prod-audit-inactive'`).run();
  seedProduct(db, 'prod-audit-deleted', 'cat-audit', 'Removed Drink', 75);
  db.prepare(`UPDATE products SET deleted_at = ? WHERE id = 'prod-audit-deleted'`).run(now());
  seedProduct(db, 'prod-audit-edit', 'cat-audit', 'Edit Soft Target', 40);
  seedTable(db, 'tbl-audit-sync', 'A1');

  const app = createApp({
    '/api/settings': settingsRoutes,
    '/api/customers': customerRoutes,
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/refunds': refundRoutes,
    '/api/reports': reportRoutes,
    '/api/tables': tableRoutes,
    '/api/held-orders': heldOrderRoutes,
    '/api/db': databaseRoutes,
  });
  const { baseUrl, server } = await startServer(app);

  // Separate minimal server mounting real `requireAuth` BEFORE JSON parsers matching main/server.ts
  const limitApp = express();
  limitApp.use(requireAuth);
  const preLoginParser = express.json({ limit: '300kb' });
  const defaultParser = express.json({ limit: DEFAULT_API_JSON_BODY_LIMIT });
  const importParser = express.json({ limit: API_JSON_BODY_LIMIT });
  limitApp.use((req, res, next) => {
    const reqPath = req.path.toLowerCase();
    if (reqPath === '/api/support-ticket/pre-login') return preLoginParser(req, res, next);
    if (reqPath === '/api/db/import') return importParser(req, res, next);
    return defaultParser(req, res, next);
  });
  limitApp.use((error: any, _req: any, res: any, next: any) => {
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Payload too large' });
    }
    return next(error);
  });
  limitApp.post('/api/orders', (_req, res) => res.status(200).json({ ok: true }));
  limitApp.post('/api/support-ticket/pre-login', (_req, res) => res.status(200).json({ ok: true }));
  limitApp.use('/api/db', databaseRoutes);
  const { baseUrl: limitBaseUrl, server: limitServer } = await startServer(limitApp);

  try {
    // 1. Settings secret masking + timezone validation
    const ts = now();
    for (const [k, v] of [
      ['supabase_url', 'https://project-secret.supabase.co'],
      ['supabase_store_id', 'store-secret-123456'],
      ['supabase_sync_token', 'enc:v1:raw-token-payload'],
      ['supabase_last_error', 'https://token:secret@supabase.co/err'],
    ] as const) {
      db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(k, v, ts);
    }
    const settingsRes = await api(baseUrl, '/api/settings', { headers: ownerAuth });
    assertEqual(settingsRes.status, 200, 'settings GET returns 200');
    const pub = settingsRes.data.settings;
    assertEqual(pub.supabase_sync_token, '****', 'supabase_sync_token is masked');
    assertEqual(
      pub.supabase_last_error,
      'Supabase sync request failed',
      'supabase_last_error is replaced with generic message',
    );
    assert(
      String(pub.supabase_url).startsWith('****') && !String(pub.supabase_url).includes('https://'),
      'supabase_url hides origin while masking',
    );
    assert(
      String(pub.supabase_store_id).startsWith('****') &&
        !String(pub.supabase_store_id).includes('store-secret'),
      'supabase_store_id hides store UUID prefix while masking',
    );

    const badTz = await api(baseUrl, '/api/settings/timezone', {
      method: 'PUT',
      body: { value: 'Mars/Olympus_Mons' },
      headers: ownerAuth,
    });
    assertEqual(badTz.status, 400, 'invalid IANA timezone rejected with 400');
    const goodTz = await api(baseUrl, '/api/settings/timezone', {
      method: 'PUT',
      body: { value: 'Africa/Cairo' },
      headers: ownerAuth,
    });
    assertEqual(goodTz.status, 200, 'valid IANA timezone accepted');
    // Reset to UTC so report day boundaries below stay aligned with localToday
    await api(baseUrl, '/api/settings/timezone', {
      method: 'PUT',
      body: { value: 'UTC' },
      headers: ownerAuth,
    });

    // 2. JSON body limits & pre-parse auth check
    assertEqual(DEFAULT_API_JSON_BODY_LIMIT, '1mb', 'DEFAULT_API_JSON_BODY_LIMIT is 1mb');
    assertEqual(API_JSON_BODY_LIMIT, '50mb', 'API_JSON_BODY_LIMIT for db import is 50mb');
    const over1MbBody = { pad: 'x'.repeat(1_200_000) };
    const unauthLarge = await api(limitBaseUrl, '/api/orders', {
      method: 'POST',
      body: over1MbBody,
    });
    assertEqual(
      unauthLarge.status,
      401,
      'unauthenticated >1mb request rejected at 401 before body limit allocation',
    );
    const authLargeOrder = await api(limitBaseUrl, '/api/orders', {
      method: 'POST',
      body: over1MbBody,
      headers: ownerAuth,
    });
    assertEqual(
      authLargeOrder.status,
      413,
      'authenticated general endpoint enforces 1mb limit (413)',
    );
    const preLoginLarge = await api(limitBaseUrl, '/api/support-ticket/pre-login', {
      method: 'POST',
      body: { pad: 'y'.repeat(350_000) },
    });
    assertEqual(preLoginLarge.status, 413, 'pre-login support endpoint enforces 300kb limit (413)');
    const importOver1Mb = await api(limitBaseUrl, '/api/db/import', {
      method: 'POST',
      body: { pad: 'z'.repeat(1_200_000) },
      headers: ownerAuth,
    });
    assertEqual(
      importOver1Mb.status,
      400,
      '/api/db/import accepts >1mb payloads past parser without 413',
    );

    // 3. Canonical wallet balance consistency across loyalty, customers, orders, and bills
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('loyalty_enabled', 'true', ?)
       ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = excluded.updated_at`,
    ).run(ts);
    db.prepare(
      `INSERT INTO customers (id, name, phone, is_active, created_at, updated_at)
       VALUES ('cust-wallet-1', 'Loyal Guest', '+201099988877', 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO loyalty_ledger (customer_id, type, amount, description, expires_at, created_at, updated_at)
       VALUES
         ('cust-wallet-1', 'credit', 100, 'Legacy expiring credit', '2020-01-01 00:00:00', ?, ?),
         ('cust-wallet-1', 'credit', 50.5, 'Current credit', NULL, ?, ?),
         ('cust-wallet-1', 'debit', 10.25, 'Partial redemption', NULL, ?, ?)`,
    ).run(ts, ts, ts, ts, ts, ts);

    assertEqual(
      computeCustomerWalletBalance(db, 'cust-wallet-1'),
      140.25,
      'computeCustomerWalletBalance ignores legacy expires_at and uses Decimal precision',
    );
    assertEqual(
      computeCustomerWalletBalancesMap(db, ['cust-wallet-1']).get('cust-wallet-1'),
      140.25,
      'batch wallet balance map matches single balance (140.25)',
    );
    const custRes = await api(baseUrl, '/api/customers/cust-wallet-1', { headers: ownerAuth });
    assertEqual(
      custRes.data.customer.walletBalance,
      140.25,
      'GET /customers/:id matches canonical balance',
    );

    const walletOrder = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: {
        type: 'takeaway',
        customer_id: 'cust-wallet-1',
        items: [{ product_id: 'prod-audit-1', quantity: 1 }],
      },
      headers: ownerAuth,
    });
    assertEqual(walletOrder.status, 201, 'order created for loyalty customer');
    const walletBill = await api(baseUrl, '/api/bills/generate', {
      method: 'POST',
      body: { order_id: walletOrder.data.order.id },
      headers: ownerAuth,
    });
    const walletBillGet = await api(baseUrl, `/api/bills/${walletBill.data.bill.id}`, {
      headers: ownerAuth,
    });
    assertEqual(
      walletBillGet.data.bill.points_balance,
      140.25,
      'GET /bills/:id points_balance matches canonical balance',
    );
    const walletOrdersList = await api(baseUrl, `/api/orders`, {
      headers: ownerAuth,
    });
    const listedWalletOrder = walletOrdersList.data.orders.find(
      (o: any) => o.id === walletOrder.data.order.id,
    );
    assertEqual(
      listedWalletOrder?.bill?.points_balance,
      140.25,
      'GET /orders embeds identical points_balance on linked bill',
    );
    const walletPay = await api(baseUrl, `/api/bills/${walletBill.data.bill.id}/payment`, {
      method: 'POST',
      body: { method: 'wallet', amount: 100 },
      headers: ownerAuth,
    });
    assertEqual(walletPay.status, 200, 'checkout wallet payment accepts full canonical balance');

    // 4. Reports exclude refunded items & void_adjustment rows
    const rptOrder1 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: { type: 'takeaway', items: [{ product_id: 'prod-audit-1', quantity: 1 }] },
      headers: ownerAuth,
    });
    const rptBill1 = await api(baseUrl, '/api/bills/generate', {
      method: 'POST',
      body: { order_id: rptOrder1.data.order.id },
      headers: ownerAuth,
    });
    await api(baseUrl, `/api/bills/${rptBill1.data.bill.id}/payment`, {
      method: 'POST',
      body: { method: 'cash', amount: null },
      headers: ownerAuth,
    });
    db.prepare(`UPDATE order_items SET status = 'ready' WHERE order_id = ?`).run(
      rptOrder1.data.order.id,
    );
    const rptRefund = await api(baseUrl, '/api/refunds', {
      method: 'POST',
      body: {
        bill_id: rptBill1.data.bill.id,
        order_item_id: rptOrder1.data.order.items[0].id,
        method: 'cash',
        override_pin: '1234',
        manager_id: managerId,
      },
      headers: ownerAuth,
    });
    assertEqual(rptRefund.status, 201, 'item refund recorded for reporting exclusion check');

    const todayStr = localDateInTimezone(new Date(), 'UTC', '00:00');
    const finSummaryRes = await api(
      baseUrl,
      `/api/reports/financial-summary?startDate=${todayStr}&endDate=${todayStr}`,
      { headers: ownerAuth },
    );
    assertEqual(finSummaryRes.status, 200, 'financial-summary returns 200');
    assertEqual(
      finSummaryRes.data.financialSummary.profitability.total_quantity,
      1,
      'settled profitability excludes refunded item & void_adjustment (only non-refunded wallet order remains)',
    );
    assertEqual(
      finSummaryRes.data.financialSummary.profitability.net_revenue,
      100,
      'settled profitability net_revenue equals 100 instead of 200',
    );
    const insightsRes = await api(
      baseUrl,
      `/api/reports/insights?start_date=${todayStr}&end_date=${todayStr}`,
      { headers: ownerAuth },
    );
    assertEqual(insightsRes.status, 200, 'insights returns 200');
    const auditCatRow = insightsRes.data.topCategories.find(
      (c: any) => c.category_id === 'cat-audit',
    );
    assertEqual(
      auditCatRow?.quantity,
      1,
      'topCategories quantity excludes refunded/void_adjustment rows',
    );
    assertEqual(auditCatRow?.revenue, 100, 'topCategories revenue equals 100');

    // 5. Catalog inactive/deleted rejection vs preserveSelections edit bypass
    const inactiveCreate = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: { type: 'takeaway', items: [{ product_id: 'prod-audit-inactive', quantity: 1 }] },
      headers: ownerAuth,
    });
    assertEqual(inactiveCreate.status, 400, 'order create rejects inactive product with 400');
    const deletedCreate = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: { type: 'takeaway', items: [{ product_id: 'prod-audit-deleted', quantity: 1 }] },
      headers: ownerAuth,
    });
    assertEqual(deletedCreate.status, 400, 'order create rejects deleted_at product with 400');

    const softOrderRes = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: { type: 'takeaway', items: [{ product_id: 'prod-audit-edit', quantity: 3 }] },
      headers: ownerAuth,
    });
    assertEqual(softOrderRes.status, 201, 'order created before product deactivation');
    const softOrder = softOrderRes.data.order;
    db.prepare(`UPDATE products SET is_active = 0 WHERE id = 'prod-audit-edit'`).run();

    const inactiveAppend = await api(baseUrl, `/api/orders/${softOrder.id}/items`, {
      method: 'POST',
      body: { items: [{ product_id: 'prod-audit-edit', quantity: 1 }] },
      headers: ownerAuth,
    });
    assertEqual(inactiveAppend.status, 400, 'appending newly deactivated product fails with 400');

    const preserveEdit = await api(
      baseUrl,
      `/api/orders/${softOrder.id}/items/${softOrder.items[0].id}/edit`,
      {
        method: 'PATCH',
        body: { quantity: 2, expected_edit_version: 0 },
        headers: { ...ownerAuth, 'Idempotency-Key': 'audit-preserve-edit-1' },
      },
    );
    assertEqual(
      preserveEdit.status,
      200,
      'editing item quantity on order preserves selections even after product is deactivated',
    );

    // 6. Multi-order & held-order table state synchronization
    const tblOrderA = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: {
        type: 'dine_in',
        table_id: 'tbl-audit-sync',
        items: [{ product_id: 'prod-audit-1', quantity: 1 }],
      },
      headers: ownerAuth,
    });
    const tblOrderB = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: {
        type: 'dine_in',
        table_id: 'tbl-audit-sync',
        items: [{ product_id: 'prod-audit-1', quantity: 1 }],
      },
      headers: ownerAuth,
    });
    assertEqual(tblOrderA.status, 201, 'first dine-in order created on table');
    assertEqual(tblOrderB.status, 201, 'second concurrent dine-in order created on same table');

    const tblBillA = await api(baseUrl, '/api/bills/generate', {
      method: 'POST',
      body: { order_id: tblOrderA.data.order.id },
      headers: ownerAuth,
    });
    await api(baseUrl, `/api/bills/${tblBillA.data.bill.id}/payment`, {
      method: 'POST',
      body: { method: 'cash', amount: null },
      headers: ownerAuth,
    });
    const statusAfterOrderA = (
      db.prepare(`SELECT status FROM tables WHERE id = 'tbl-audit-sync'`).get() as {
        status: string;
      }
    ).status;
    assertEqual(
      statusAfterOrderA,
      'occupied',
      'settling first order keeps table occupied while second active order remains',
    );

    const convertB = await api(
      baseUrl,
      `/api/orders/${tblOrderB.data.order.id}/convert-to-takeaway`,
      { method: 'PATCH', headers: ownerAuth },
    );
    assertEqual(convertB.status, 200, 'second order converted to takeaway');
    const statusAfterConvertB = (
      db.prepare(`SELECT status FROM tables WHERE id = 'tbl-audit-sync'`).get() as {
        status: string;
      }
    ).status;
    assertEqual(
      statusAfterConvertB,
      'available',
      'converting last active order to takeaway returns table to available',
    );

    const tblOrderC = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: {
        type: 'dine_in',
        table_id: 'tbl-audit-sync',
        items: [{ product_id: 'prod-audit-1', quantity: 1 }],
      },
      headers: ownerAuth,
    });
    const heldRes = await api(baseUrl, '/api/held-orders', {
      method: 'POST',
      body: {
        tableId: 'tbl-audit-sync',
        guestCount: 2,
        items: [
          {
            id: 'held-line-1',
            product: { id: 'prod-audit-1', name: 'House Blend', price: 100 },
            quantity: 1,
            addons: [],
            specialInstructions: '',
          },
        ],
      },
      headers: ownerAuth,
    });
    assertEqual(heldRes.status, 200, 'held order saved alongside active dine-in order');
    assert(Boolean(heldRes.data.id), 'held order save returns held id');
    const cancelC = await api(baseUrl, `/api/orders/${tblOrderC.data.order.id}/status`, {
      method: 'PATCH',
      body: { status: 'cancelled', reason: 'Keep held' },
      headers: ownerAuth,
    });
    assertEqual(cancelC.status, 200, 'cancelling active order succeeds');
    const statusWithHeld = (
      db.prepare(`SELECT status FROM tables WHERE id = 'tbl-audit-sync'`).get() as {
        status: string;
      }
    ).status;
    assertEqual(
      statusWithHeld,
      'held',
      'cancelling active order while held order exists transitions table to held instead of available',
    );
    const delHeld = await api(
      baseUrl,
      `/api/held-orders/tbl-audit-sync?heldOrderId=${encodeURIComponent(heldRes.data.id)}`,
      {
        method: 'DELETE',
        headers: ownerAuth,
      },
    );
    assertEqual(delHeld.status, 200, 'held order deleted');
    assertEqual(
      delHeld.data.deleted,
      true,
      'held order delete confirms deletion with matching heldOrderId',
    );
    const statusAfterHeldDel = (
      db.prepare(`SELECT status FROM tables WHERE id = 'tbl-audit-sync'`).get() as {
        status: string;
      }
    ).status;
    assertEqual(statusAfterHeldDel, 'available', 'deleting held order frees table to available');

    // 7. Sparse multi-row DB import keeps optional keys present only on later rows
    db.prepare(`UPDATE products SET stock_quantity = 0`).run();
    const sparseImportRes = await api(baseUrl, '/api/db/import', {
      method: 'POST',
      body: {
        overwrite: false,
        data: {
          schema_version: getCurrentSchemaVersion(),
          data: {
            settings: [],
            categories: [],
            products: [],
            users: [],
            customers: [
              {
                id: 'imp-sparse-1',
                name: 'First Sparse',
                phone: '+201001112233',
                is_active: 1,
                created_at: ts,
                updated_at: ts,
              },
              {
                id: 'imp-sparse-2',
                name: 'Second Rich',
                phone: '+201004445566',
                email: 'rich@example.com',
                notes: 'Optional field only on row 2',
                is_active: 1,
                created_at: ts,
                updated_at: ts,
              },
            ],
          },
        },
      },
      headers: ownerAuth,
    });
    assertEqual(sparseImportRes.status, 200, 'sparse multi-row customer import succeeds');
    const impRow2 = db
      .prepare(`SELECT email, notes FROM customers WHERE id = 'imp-sparse-2'`)
      .get() as { email: string | null; notes: string | null } | undefined;
    assertEqual(impRow2?.email, 'rich@example.com', 'row 2 email preserved despite row 1 omission');
    assertEqual(
      impRow2?.notes,
      'Optional field only on row 2',
      'row 2 notes preserved despite row 1 omission',
    );

    // 8. Negative tax rate in exclusive pricing mode fails loudly instead of silently clamping or discounting
    let threwNegativeRate = false;
    try {
      TaxEngine.calculate({
        country: 'XX',
        currency: 'USD',
        transactionDate: '2026-01-01',
        pack: {
          schemaVersion: 1,
          id: 'test-neg-pack',
          publisher: 'test',
          version: '1.0.0',
          country: 'XX',
          jurisdiction: 'XX',
          currency: 'USD',
          effectiveFrom: '2020-01-01',
          publishedAt: '2020-01-01',
          minFloVersion: '1.0.0',
          taxPoint: 'order_created',
          inclusivePricingDefault: false,
          registrationNumberLabel: 'Tax ID',
          categories: [
            { id: 'std', label: 'Standard', ruleIds: ['neg-rule'], defaultBehavior: 'exclusive' },
          ],
          defaultCategories: {
            product: 'std',
            packaging: 'std',
            delivery: 'std',
            service_charge: 'std',
            addon: 'std',
          },
          unclassifiedCategoryId: 'std',
          rules: [
            {
              id: 'neg-rule',
              label: 'Bad Neg Tax',
              type: 'percent',
              categoryIds: ['std'],
              rate: '-5',
            },
          ],
          taxRounding: {
            scope: 'line',
            method: 'half_up',
            decimalPlaces: 2,
            remainderAllocation: 'largest_remainder',
          },
          payableRounding: { increment: '0.01', method: 'half_up' },
        },
        lines: [
          { lineId: 'l1', kind: 'product', quantity: '1', unitPrice: '100', taxCategoryId: 'std' },
        ],
      });
    } catch {
      threwNegativeRate = true;
    }
    assert(threwNegativeRate, 'TaxEngine rejects negative exclusive tax rate');
  } finally {
    limitServer.close();
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }

  const { passed, failed, total } = getResults();
  console.log(`\n${passed}/${total} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
