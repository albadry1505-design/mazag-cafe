/**
 * Telegram Admin Alerts & Offline Outbox Integration Tests
 *
 * Usage: node tests/run-electron-node-test.cjs tests/telegram-alerts.test.ts
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-telegram-alerts-'));

Module._load = function (request: string, _parent: unknown, _isMain: boolean) {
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

process.env.JWT_SECRET = 'test-secret-telegram-alerts';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { initTestDb, createApp, startServer, api, closeDatabase, now } =
  require('./helpers/test-setup') as typeof import('./helpers/test-setup');
const { getJWTSecret } = require('../main/routes/auth') as typeof import('../main/routes/auth');
const { runHealthCheck } =
  require('../main/services/schema-health') as typeof import('../main/services/schema-health');
const { telegramAlerts, setTelegramApiBaseUrlForTests } =
  require('../main/services/telegram') as typeof import('../main/services/telegram');
const { telegramRoutes } =
  require('../main/routes/telegram') as typeof import('../main/routes/telegram');
const { orderRoutes } = require('../main/routes/orders') as typeof import('../main/routes/orders');
const { heldOrderRoutes } =
  require('../main/routes/held-orders') as typeof import('../main/routes/held-orders');
const { settingsRoutes } =
  require('../main/routes/settings') as typeof import('../main/routes/settings');
const { databaseRoutes } =
  require('../main/routes/database') as typeof import('../main/routes/database');

async function startMockTelegramServer() {
  const sentMessages: Array<{
    path: string;
    chat_id: string;
    text: string;
    parse_mode: string;
  }> = [];
  let failMode: { status: number; description: string; retryAfter?: number } | null = null;
  let nextMessageId = 100;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (failMode) {
        const mode = failMode;
        res.writeHead(mode.status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: false,
            error_code: mode.status,
            description: mode.description,
            ...(mode.retryAfter ? { parameters: { retry_after: mode.retryAfter } } : {}),
          }),
        );
        return;
      }

      const parsed = JSON.parse(body || '{}') as {
        chat_id?: string;
        text?: string;
        parse_mode?: string;
      };
      sentMessages.push({
        path: req.url || '',
        chat_id: String(parsed.chat_id || ''),
        text: String(parsed.text || ''),
        parse_mode: String(parsed.parse_mode || ''),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          result: { message_id: ++nextMessageId },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    sentMessages,
    setFailMode: (mode: { status: number; description: string; retryAfter?: number } | null) => {
      failMode = mode;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function seedUser(db: any, id: string, name: string, role: string, pin?: string) {
  const email = `${id}@mazag.test`;
  const ts = now();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    id,
    name,
    email,
    bcrypt.hashSync('testpass123', 10),
    role,
    pin ? bcrypt.hashSync(pin, 10) : null,
    ts,
    ts,
  );
  return {
    Authorization: `Bearer ${jwt.sign({ userId: id, email, role }, getJWTSecret(), { expiresIn: '1h' })}`,
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  stepMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

async function run() {
  const mockTg = await startMockTelegramServer();
  setTelegramApiBaseUrlForTests(mockTg.baseUrl);
  let httpServer: http.Server | null = null;

  try {
    const db = initTestDb();

    // 1. Schema health check must report 0 findings on v129
    const health = runHealthCheck();
    assert.equal(
      health.findings.length,
      0,
      `Expected 0 schema health findings, got: ${JSON.stringify(health.findings)}`,
    );

    const ts = now();
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('business_name', 'كافيه مزاج', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(ts);

    const ownerHeaders = seedUser(db, 'owner-tg', 'Mohamed Owner', 'owner', '1234');
    const managerHeaders = seedUser(db, 'mgr-tg', 'Sara Manager', 'manager', '4321');
    const cashierHeaders = seedUser(db, 'cashier-tg', 'Ali Cashier', 'cashier');

    db.prepare(
      `INSERT INTO categories (id, name, sort_order, is_active, created_at, updated_at)
       VALUES ('cat-tg', 'Drinks', 1, 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO products (id, category_id, name, price, cost, stock_quantity, is_active, created_at, updated_at)
       VALUES ('prod-tg-1', 'cat-tg', 'Spanish Latte', 85, 25, 100, 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO products (id, category_id, name, price, cost, stock_quantity, is_active, created_at, updated_at)
       VALUES ('prod-tg-2', 'cat-tg', 'Espresso', 45, 10, 100, 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO tables (id, number, capacity, status, floor, is_active, created_at, updated_at)
       VALUES ('tbl-tg-1', 'T12', 4, 'available', 'Main', 1, ?, ?)`,
    ).run(ts, ts);

    const app = createApp({
      '/api/telegram': telegramRoutes,
      '/api/orders': orderRoutes,
      '/api/held-orders': heldOrderRoutes,
      '/api/settings': settingsRoutes,
      '/api/db': databaseRoutes,
    });
    const started = await startServer(app);
    httpServer = started.server;
    const baseUrl = started.baseUrl;

    telegramAlerts.start();

    // 2. RBAC checks: cashier cannot view/update Telegram config
    const cashierStatusRes = await api(baseUrl, '/api/telegram/status', {
      headers: cashierHeaders,
    });
    assert.equal(cashierStatusRes.status, 403);

    const cashierPutRes = await api(baseUrl, '/api/telegram/config', {
      method: 'PUT',
      headers: cashierHeaders,
      body: {
        enabled: true,
        bot_token: '123456:ABCdefGHIjklMNOpqrSTUvwxYZ1234',
        admin_chat_id: '99887766',
      },
    });
    assert.equal(cashierPutRes.status, 403);

    // 3. Validation checks
    const badTokenRes = await api(baseUrl, '/api/telegram/config', {
      method: 'PUT',
      headers: ownerHeaders,
      body: { enabled: true, bot_token: 'not-a-token', admin_chat_id: '99887766' },
    });
    assert.equal(badTokenRes.status, 400);

    const missingCredsEnableRes = await api(baseUrl, '/api/telegram/config', {
      method: 'PUT',
      headers: ownerHeaders,
      body: { enabled: true },
    });
    assert.equal(missingCredsEnableRes.status, 400);

    // 4. Configure valid Bot Token & Admin Chat ID
    const secretToken = '123456789:AAH_super_secret_bot_token_value_12345';
    const adminChatId = '-100987654321';
    const saveRes = await api(baseUrl, '/api/telegram/config', {
      method: 'PUT',
      headers: ownerHeaders,
      body: {
        enabled: true,
        bot_token: secretToken,
        admin_chat_id: adminChatId,
      },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.data.enabled, true);
    assert.equal(saveRes.data.configured, true);
    assert.equal(saveRes.data.has_bot_token, true);
    assert.equal(saveRes.data.admin_chat_id, adminChatId);
    assert.equal(JSON.stringify(saveRes.data).includes(secretToken), false);

    // Token must be encrypted at rest in settings table
    const storedTokenRow = db
      .prepare("SELECT value FROM settings WHERE key = 'telegram_bot_token'")
      .get() as { value: string };
    assert.ok(
      storedTokenRow.value.startsWith('enc:v1:'),
      'Bot token must be encrypted with safeStorage',
    );

    // Direct /api/settings/telegram_bot_token read must be blocked with 403
    const directReadRes = await api(baseUrl, '/api/settings/telegram_bot_token', {
      headers: ownerHeaders,
    });
    assert.equal(directReadRes.status, 403);

    // Export must redact Telegram secrets and exclude outbox table
    const exportRes = await api(baseUrl, '/api/db/export', { headers: ownerHeaders });
    assert.equal(exportRes.status, 200);
    assert.equal(exportRes.data.data.telegram_notification_outbox, undefined);
    const exportedTokenSetting = (exportRes.data.data.settings || []).find(
      (s: any) => s.key === 'telegram_bot_token',
    );
    assert.equal(exportedTokenSetting?.value, '[REDACTED]');

    // 5. Test notification endpoint
    const testRes = await api(baseUrl, '/api/telegram/test', {
      method: 'POST',
      headers: ownerHeaders,
    });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.data.ok, true);
    assert.equal(mockTg.sentMessages.length, 1);
    assert.equal(mockTg.sentMessages[0].chat_id, adminChatId);
    assert.ok(
      mockTg.sentMessages[0].path.includes(`/bot${encodeURIComponent(secretToken)}/sendMessage`),
    );
    assert.ok(mockTg.sentMessages[0].text.includes('رسالة تجريبية'));

    // 6. Direct ongoing order cancellation (pending -> cancelled) triggers Telegram alert
    const createOrder1 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: cashierHeaders,
      body: {
        type: 'dine_in',
        table_id: 'tbl-tg-1',
        items: [{ product_id: 'prod-tg-1', quantity: 2 }],
      },
    });
    assert.equal(createOrder1.status, 201);
    const order1 = createOrder1.data.order;

    const cancelOrder1 = await api(baseUrl, `/api/orders/${order1.id}/status`, {
      method: 'PATCH',
      headers: cashierHeaders,
      body: { status: 'cancelled', reason: 'العميل غير رأيه' },
    });
    assert.equal(cancelOrder1.status, 200);

    await waitForCondition(() => mockTg.sentMessages.length === 2);
    const msg1 = mockTg.sentMessages[1];
    assert.ok(msg1.text.includes(`#${order1.order_number}`), 'Alert must include order number');
    assert.ok(msg1.text.includes('T12'), 'Alert must include table name');
    assert.ok(msg1.text.includes('Spanish Latte'), 'Alert must include cancelled items');
    assert.ok(msg1.text.includes('Ali Cashier'), 'Alert must include actor name');
    assert.ok(msg1.text.includes('العميل غير رأيه'), 'Alert must include cancellation reason');
    assert.ok(msg1.text.includes('قيد الانتظار'), 'Alert must include previous status');

    // Idempotent repeat cancel must not duplicate alert
    const repeatCancel1 = await api(baseUrl, `/api/orders/${order1.id}/status`, {
      method: 'PATCH',
      headers: cashierHeaders,
      body: { status: 'cancelled' },
    });
    assert.equal(repeatCancel1.status, 200);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(mockTg.sentMessages.length, 2, 'Idempotent cancel must not send duplicate alert');

    // 7. Cancelling an in-progress (preparing) order with manager PIN includes approver name
    const createOrder2 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: cashierHeaders,
      body: {
        type: 'takeaway',
        items: [{ product_id: 'prod-tg-2', quantity: 1 }],
      },
    });
    assert.equal(createOrder2.status, 201);
    const order2 = createOrder2.data.order;

    const prepOrder2 = await api(baseUrl, `/api/orders/${order2.id}/status`, {
      method: 'PATCH',
      headers: managerHeaders,
      body: { status: 'preparing' },
    });
    assert.equal(prepOrder2.status, 200);

    const cancelOrder2 = await api(baseUrl, `/api/orders/${order2.id}/status`, {
      method: 'PATCH',
      headers: cashierHeaders,
      body: { status: 'cancelled', reason: 'تأخر التحضير', override_pin: '4321' },
    });
    assert.equal(cancelOrder2.status, 200);

    await waitForCondition(() => mockTg.sentMessages.length === 3);
    const msg2 = mockTg.sentMessages[2];
    assert.ok(msg2.text.includes(`#${order2.order_number}`));
    assert.ok(msg2.text.includes('قيد التحضير'));
    assert.ok(msg2.text.includes('Sara Manager'), 'Alert must include manager approver name');

    // 8. Partial item cancellation must NOT trigger an alert; cancelling the LAST item MUST trigger with original total
    const createOrder3 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: ownerHeaders,
      body: {
        type: 'takeaway',
        items: [
          { product_id: 'prod-tg-1', quantity: 1 },
          { product_id: 'prod-tg-2', quantity: 1 },
        ],
      },
    });
    assert.equal(createOrder3.status, 201);
    const order3 = createOrder3.data.order;
    assert.equal(order3.items.length, 2);

    const cancelFirstItem = await api(
      baseUrl,
      `/api/orders/${order3.id}/items/${order3.items[0].id}/cancel`,
      {
        method: 'PATCH',
        headers: ownerHeaders,
        body: { reason: 'حذف صنف واحد فقط' },
      },
    );
    assert.equal(cancelFirstItem.status, 200);
    assert.equal(cancelFirstItem.data.order.status, 'pending');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(mockTg.sentMessages.length, 3, 'Partial item cancel must NOT send Telegram alert');

    const cancelLastItem = await api(
      baseUrl,
      `/api/orders/${order3.id}/items/${order3.items[1].id}/cancel`,
      {
        method: 'PATCH',
        headers: ownerHeaders,
        body: { reason: 'إلغاء آخر صنف' },
      },
    );
    assert.equal(cancelLastItem.status, 200);
    assert.equal(cancelLastItem.data.order.status, 'cancelled');

    await waitForCondition(() => mockTg.sentMessages.length === 4);
    const msg3 = mockTg.sentMessages[3];
    assert.ok(msg3.text.includes(`#${order3.order_number}`));
    assert.ok(msg3.text.includes('Espresso'));
    assert.ok(
      !msg3.text.includes('0.00'),
      'Last-item cancel must preserve non-zero pre-cancel total',
    );

    // 9. Held-order deletion and completed-order cancel rejection must NOT trigger alerts
    const holdRes = await api(baseUrl, '/api/held-orders', {
      method: 'POST',
      headers: cashierHeaders,
      body: {
        tableId: 'tbl-tg-1',
        items: [
          {
            id: 'line-1',
            product: { id: 'prod-tg-1', name: 'Spanish Latte', price: 85 },
            quantity: 1,
            addons: [],
          },
        ],
        guestCount: 2,
      },
    });
    assert.equal(holdRes.status, 200);
    const delHoldRes = await api(
      baseUrl,
      `/api/held-orders/tbl-tg-1?heldOrderId=${encodeURIComponent(holdRes.data.id)}`,
      { method: 'DELETE', headers: cashierHeaders },
    );
    assert.equal(delHoldRes.status, 200);

    const createOrder4 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: ownerHeaders,
      body: { type: 'takeaway', items: [{ product_id: 'prod-tg-2', quantity: 1 }] },
    });
    assert.equal(createOrder4.status, 201);
    const order4 = createOrder4.data.order;
    const completeOrder4 = await api(baseUrl, `/api/orders/${order4.id}/status`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: { status: 'completed', override_pin: '1234' },
    });
    assert.equal(completeOrder4.status, 200);
    const cancelCompletedRes = await api(baseUrl, `/api/orders/${order4.id}/status`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: { status: 'cancelled' },
    });
    assert.equal(cancelCompletedRes.status, 400);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(mockTg.sentMessages.length, 4);

    // 10. Network outage buffering -> flush when connectivity returns (and secret redaction in last_error)
    mockTg.setFailMode({
      status: 502,
      description: `Upstream failed for bot${secretToken}`,
    });

    const createOrder5 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: cashierHeaders,
      body: { type: 'delivery', items: [{ product_id: 'prod-tg-1', quantity: 1 }] },
    });
    assert.equal(createOrder5.status, 201);
    const order5 = createOrder5.data.order;

    const cancelOrder5 = await api(baseUrl, `/api/orders/${order5.id}/status`, {
      method: 'PATCH',
      headers: cashierHeaders,
      body: { status: 'cancelled', reason: 'انقطاع النت وقتها' },
    });
    assert.equal(
      cancelOrder5.status,
      200,
      'Order cancel must succeed even when Telegram is unreachable',
    );

    await waitForCondition(() => {
      const row = db
        .prepare('SELECT status, last_error FROM telegram_notification_outbox WHERE order_id = ?')
        .get(order5.id) as { status: string; last_error: string | null } | undefined;
      return Boolean(row && row.status === 'failed');
    });

    const statusDuringOutage = await api(baseUrl, '/api/telegram/status', {
      headers: ownerHeaders,
    });
    assert.equal(statusDuringOutage.data.failed_count, 1);
    assert.ok(statusDuringOutage.data.last_error);
    assert.equal(
      String(statusDuringOutage.data.last_error).includes(secretToken),
      false,
      'Sanitized error must never leak bot token',
    );

    // Backdate created_at > 60s to verify delayed-delivery marker when flushed after reconnect
    db.prepare(
      `UPDATE telegram_notification_outbox
       SET created_at = strftime('%Y-%m-%d %H:%M:%f', 'now', '-120 seconds')
       WHERE order_id = ?`,
    ).run(order5.id);

    mockTg.setFailMode(null);
    const flushRes = await api(baseUrl, '/api/telegram/flush', {
      method: 'POST',
      headers: ownerHeaders,
    });
    assert.equal(flushRes.status, 200);
    assert.equal(flushRes.data.pending_count, 0);
    assert.equal(flushRes.data.failed_count, 0);
    assert.equal(mockTg.sentMessages.length, 5);
    assert.ok(mockTg.sentMessages[4].text.includes(`#${order5.order_number}`));
    assert.ok(mockTg.sentMessages[4].text.includes('تم الإرسال بعد عودة الاتصال بالإنترنت'));

    // 11. Offline mode queues alerts locally and automatically flushes when offline_mode is turned OFF
    const offlineOnRes = await api(baseUrl, '/api/settings/offline-mode', {
      method: 'PUT',
      headers: ownerHeaders,
      body: { offline_mode: true },
    });
    assert.equal(offlineOnRes.status, 200);
    assert.equal(offlineOnRes.data.offline_mode, true);

    const testWhileOffline = await api(baseUrl, '/api/telegram/test', {
      method: 'POST',
      headers: ownerHeaders,
    });
    assert.equal(testWhileOffline.status, 503);

    const createOrder6 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: cashierHeaders,
      body: { type: 'takeaway', items: [{ product_id: 'prod-tg-2', quantity: 2 }] },
    });
    assert.equal(createOrder6.status, 201);
    const order6 = createOrder6.data.order;

    const cancelOrder6 = await api(baseUrl, `/api/orders/${order6.id}/status`, {
      method: 'PATCH',
      headers: cashierHeaders,
      body: { status: 'cancelled', reason: 'أوفلاين مود' },
    });
    assert.equal(cancelOrder6.status, 200);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(
      mockTg.sentMessages.length,
      5,
      'Must not make outbound requests while offline_mode is on',
    );

    const statusWhileOffline = await api(baseUrl, '/api/telegram/status', {
      headers: ownerHeaders,
    });
    assert.equal(statusWhileOffline.data.pending_count, 1);

    // Turn offline_mode OFF -> service reloads and automatically flushes queued alert
    const offlineOffRes = await api(baseUrl, '/api/settings/offline-mode', {
      method: 'PUT',
      headers: ownerHeaders,
      body: { offline_mode: false },
    });
    assert.equal(offlineOffRes.status, 200);

    await waitForCondition(() => mockTg.sentMessages.length === 6);
    assert.ok(mockTg.sentMessages[5].text.includes(`#${order6.order_number}`));

    const statusAfterReconnect = await api(baseUrl, '/api/telegram/status', {
      headers: ownerHeaders,
    });
    assert.equal(statusAfterReconnect.data.pending_count, 0);
    assert.equal(statusAfterReconnect.data.failed_count, 0);

    // 12. Poison-pill 400 marks row 'dead' without blocking subsequent alerts, and raw HTML escapes before truncation
    mockTg.setFailMode({ status: 400, description: "Bad Request: can't parse entities" });
    const createOrder7 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: cashierHeaders,
      body: { type: 'takeaway', items: [{ product_id: 'prod-tg-1', quantity: 1 }] },
    });
    assert.equal(createOrder7.status, 201);
    const order7 = createOrder7.data.order;

    const cancelOrder7 = await api(baseUrl, `/api/orders/${order7.id}/status`, {
      method: 'PATCH',
      headers: cashierHeaders,
      body: { status: 'cancelled', reason: 'Bad <entity' },
    });
    assert.equal(cancelOrder7.status, 200);
    await waitForCondition(() => {
      const row = db
        .prepare(
          'SELECT status, attempt_count FROM telegram_notification_outbox WHERE order_id = ?',
        )
        .get(order7.id) as { status: string; attempt_count: number } | undefined;
      return row?.status === 'dead';
    });

    // Clear 400 error so subsequent alert with special HTML characters + oversized lines delivers cleanly
    mockTg.setFailMode(null);
    const longProdName = `LongItem <script>&" ${'Y'.repeat(280)}`;
    db.prepare(
      `INSERT INTO products (id, category_id, name, price, is_active, created_at, updated_at)
       VALUES ('prod-tg-long', 'cat-tg', ?, 25, 1, ?, ?)`,
    ).run(longProdName, now(), now());
    const createOrder8 = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: cashierHeaders,
      body: {
        type: 'takeaway',
        items: Array.from({ length: 15 }, (_, i) => ({
          product_id: 'prod-tg-long',
          quantity: 1,
          special_instructions: `Item#${i} <tag>&"note"`,
        })),
      },
    });
    assert.equal(createOrder8.status, 201);
    const order8 = createOrder8.data.order;
    const cancelOrder8 = await api(baseUrl, `/api/orders/${order8.id}/status`, {
      method: 'PATCH',
      headers: cashierHeaders,
      body: { status: 'cancelled', reason: 'HTML <script> & "escape"' },
    });
    assert.equal(cancelOrder8.status, 200);

    await waitForCondition(() => mockTg.sentMessages.length === 7);
    const sentHtml = mockTg.sentMessages[6].text;
    assert.ok(
      sentHtml.length <= 4096,
      `Truncated Telegram message must fit 4096 chars, got ${sentHtml.length}`,
    );
    assert.ok(!sentHtml.includes('<script>'), 'Raw <script> tag must be escaped before send');
    assert.ok(sentHtml.includes('&lt;script&gt;'), 'Reason HTML must be escaped');

    const statusWithDead = await api(baseUrl, '/api/telegram/status', {
      headers: ownerHeaders,
    });
    assert.equal(statusWithDead.data.pending_count, 0);
    assert.equal(
      statusWithDead.data.failed_count,
      1,
      'Dead outbox row must surface in failed_count summary',
    );

    console.log('ALL TELEGRAM ALERTS TESTS PASSED');
  } finally {
    setTelegramApiBaseUrlForTests(null);
    await telegramAlerts.shutdown();
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }
    closeDatabase();
    await mockTg.close();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
