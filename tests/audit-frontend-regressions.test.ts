/**
 * Frontend & Cloud Portal regression tests for audit fixes:
 * - Arabic-Indic / Persian digit normalization & displayAmountToCents (money.ts)
 * - Session boundary cart clearing vs price-override cleanup (cart.ts)
 * - API 401 guard preserving active credentials on KDS, skipAuthRedirect, unauthenticated, or stale requests (api.ts)
 * - Cloud Portal paginated Supabase queries past 1,000-row cap (paginate.ts)
 *
 * Run: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/audit-frontend-regressions.test.ts
 */

import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');
const Module = require('module');
const frontendRequire = Module.createRequire(path.join(ROOT, 'frontend/package.json'));
const originalResolveFilename = (Module as { _resolveFilename: (...args: any[]) => string })
  ._resolveFilename;
const zustandPath = frontendRequire.resolve('zustand');
const axiosPath = frontendRequire.resolve('axios');

(Module as { _resolveFilename: (...args: any[]) => string })._resolveFilename = function (
  request: string,
  parent: any,
  isMain: boolean,
  options?: any,
) {
  const resolvedRequest =
    request === 'zustand'
      ? zustandPath
      : request === 'axios'
        ? axiosPath
        : request.startsWith('@/')
          ? path.resolve(ROOT, 'frontend/src', request.slice(2))
          : request;
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

// Minimal browser environment for frontend store & axios 401 interceptor checks
const storageMap = new Map<string, string>();
let currentPathname = '/pos';
const assignedUrls: string[] = [];
const dispatchedEvents: string[] = [];

(globalThis as any).window = {
  location: {
    origin: 'http://127.0.0.1:3001',
    get pathname() {
      return currentPathname;
    },
    assign: (url: string) => {
      assignedUrls.push(url);
    },
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: (ev: { type: string }) => {
    dispatchedEvents.push(ev.type);
    return true;
  },
};
(globalThis as any).Event = class SimpleEvent {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
};
(globalThis as any).localStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => {
    storageMap.set(k, String(v));
  },
  removeItem: (k: string) => {
    storageMap.delete(k);
  },
  clear: () => {
    storageMap.clear();
  },
};

const { normalizeArabicDigits, displayAmountToCents } = require('../frontend/src/lib/money');
const { useCartStore } = require('../frontend/src/store/cart');
const { notifySessionBoundary } = require('../frontend/src/store/session-events');
const apiMod = require('../frontend/src/lib/api');
const apiClient = apiMod.default;
const { fetchAllRows } = require('../cloud-portal/src/lib/supabase/paginate');

async function main() {
  // 1. Arabic/Persian digit normalization & displayAmountToCents
  assert.equal(normalizeArabicDigits(' ١٢٥٫٥٠ '), '125.50');
  assert.equal(normalizeArabicDigits('۱۲٬۳۴۵٫۶'), '12345.6');
  const identityAdapter = { toStored: (n: number) => n };
  assert.equal(displayAmountToCents('١٢٥٫٥٠', identityAdapter, 100), 12550);
  assert.equal(displayAmountToCents('۱۲٬۳۴۵٫۶۰', identityAdapter, 100), 1234560);
  assert.equal(displayAmountToCents('', identityAdapter, 100), null);
  assert.equal(displayAmountToCents('غير رقمي', identityAdapter, 100), null);

  // 2. Cart behavior across session lock vs logout boundaries
  useCartStore.getState().clearCart();
  useCartStore.getState().setOrderType('dine_in');
  useCartStore.getState().setTableId('tbl-1');
  useCartStore.getState().setCustomerId('cust-1');
  useCartStore.getState().addItem(
    {
      id: 'prod-1',
      name: 'Espresso',
      price: 50,
      sale_unit: 'each',
    } as any,
    2,
  );
  const lineId = useCartStore.getState().items[0].id;
  useCartStore.getState().setItemPriceOverride(lineId, { price: 40, reason: 'VIP' });
  assert.equal(useCartStore.getState().items[0].price_override?.price, 40);

  notifySessionBoundary('lock');
  assert.equal(useCartStore.getState().items.length, 1, 'lock preserves active cart items');
  assert.equal(useCartStore.getState().tableId, 'tbl-1', 'lock preserves tableId');
  assert.equal(
    useCartStore.getState().items[0].price_override,
    null,
    'lock clears staff-specific price_override',
  );

  notifySessionBoundary('logout');
  assert.equal(useCartStore.getState().items.length, 0, 'logout clears cart items');
  assert.equal(useCartStore.getState().tableId, null, 'logout clears tableId');
  assert.equal(useCartStore.getState().customerId, null, 'logout clears customerId');

  // 3. Axios 401 guard prevents clearing valid tokens on KDS/skipAuthRedirect/stale/unauth responses
  apiClient.defaults.adapter = async (config: any) => {
    const err: any = new Error('Unauthorized');
    err.config = config;
    err.response = { status: 401, data: { error: 'Unauthorized' } };
    throw err;
  };

  storageMap.set('token', 'fresh-token');
  storageMap.set('tenant', '{"id":1}');

  currentPathname = '/kds';
  await assert.rejects(() => apiClient.get('/orders'));
  assert.equal(storageMap.get('token'), 'fresh-token', '401 on /kds keeps token untouched');

  currentPathname = '/pos';
  await assert.rejects(() => apiClient.get('/orders', { skipAuthRedirect: true }));
  assert.equal(
    storageMap.get('token'),
    'fresh-token',
    'skipAuthRedirect 401 keeps token untouched',
  );

  // Simulate an older in-flight request carrying a stale token after session switch
  await assert.rejects(() =>
    apiClient.get('/orders', { headers: { Authorization: 'Bearer stale-token-old' } }),
  );
  assert.equal(storageMap.get('token'), 'fresh-token', 'stale token 401 keeps newer token');

  // Simulate an explicitly empty Authorization header probe (no Bearer requestToken)
  storageMap.delete('token');
  await assert.rejects(() => apiClient.get('/orders'));
  assert.equal(
    assignedUrls.length,
    0,
    'unauthenticated probe without token does not force redirect',
  );

  // Active matching token on /pos triggers credential clear & redirect
  storageMap.set('token', 'active-token');
  storageMap.set('tenant', '{"id":1}');
  await assert.rejects(() => apiClient.get('/orders'));
  assert.equal(storageMap.get('token'), undefined, 'matching active token 401 clears stored token');
  assert.equal(assignedUrls.at(-1), '/auth/login', 'matching active token 401 redirects to login');

  // 4. Cloud portal pagination across multiple 1,000-row batches
  const totalDataset = Array.from({ length: 2150 }, (_, idx) => ({ id: idx + 1 }));
  const calls: Array<[number, number]> = [];
  const paginatedResult = await fetchAllRows(async (from: number, to: number) => {
    calls.push([from, to]);
    return { data: totalDataset.slice(from, to + 1), error: null };
  });
  assert.equal(paginatedResult.error, null);
  assert.equal(
    paginatedResult.data.length,
    2150,
    'fetchAllRows collects all 2,150 rows beyond 1,000 cap',
  );
  assert.deepEqual(calls, [
    [0, 999],
    [1000, 1999],
    [2000, 2999],
  ]);

  const errorResult = await fetchAllRows(async (from: number, to: number) => {
    if (from === 1000) return { data: null, error: { message: 'boom' } };
    return { data: totalDataset.slice(from, to + 1), error: null };
  });
  assert.equal(
    errorResult.error?.message,
    'boom',
    'fetchAllRows stops and returns query error on failed page',
  );
  assert.equal(errorResult.data.length, 1000, 'fetchAllRows retains pages fetched prior to error');

  console.log('ALL AUDIT FRONTEND & CLOUD PORTAL REGRESSIONS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
