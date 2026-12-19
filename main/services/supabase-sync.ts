import * as crypto from 'node:crypto';
import type BetterSqlite3 from 'better-sqlite3';
import log from 'electron-log';
import {
  getDatabase,
  isDatabaseMaintenanceActive,
  now,
  registerDatabaseMaintenanceEndListener,
  registerDatabaseMaintenanceStartListener,
  tenantBusinessDayStartTime,
  withDatabaseRequest,
} from '../db';
import { resolveRegionalSnapshot } from '../countries';
import { assertOnlineAllowed, getOfflineModeAbortSignal, isOfflineMode } from './offline-mode';
import { decryptSecret, encryptSecret } from '../security/safe-secret';

const FLUSH_INTERVAL_MS = 3_000;
const REQUEST_TIMEOUT_MS = 12_000;
const BATCH_SIZE = 100;
const MAX_BATCHES_PER_CYCLE = 25;
const MAX_BACKOFF_MS = 300_000;
const BASE_BACKOFF_MS = 5_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SUPABASE_SYNC_ENTITIES = [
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
] as const;

export type SupabaseSyncEntity = (typeof SUPABASE_SYNC_ENTITIES)[number];

interface OutboxRow {
  id: number;
  entity_type: string;
  entity_id: string;
  op: 'upsert' | 'delete';
  attempt_count: number;
  change_seq: number;
}

export interface SupabaseSyncConfigInput {
  enabled?: boolean;
  supabase_url?: string;
  store_id?: string;
  sync_token?: string;
}

export interface SupabaseSyncStatus {
  enabled: boolean;
  configured: boolean;
  supabase_url: string;
  store_id: string;
  has_token: boolean;
  offline_mode: boolean;
  running: boolean;
  pending_count: number;
  failed_count: number;
  last_sync_at: string | null;
  last_error: string | null;
  initial_backfill_done: boolean;
}

function isLocalUrl(url: URL): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
}

export function normalizeSupabaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const url = new URL(trimmed);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalUrl(url))) {
    throw new Error('Supabase URL must use HTTPS');
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/+$/g, '');
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Sync failed');
  return raw
    .replace(/x-pos-sync-token\s*[:=]\s*\S+/gi, 'x-pos-sync-token=[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .slice(0, 240);
}

function sqliteTimestampFromMs(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

export class SupabaseSyncService {
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private flushPromise: Promise<void> | null = null;
  private flushing = false;
  private runtimeStarted = false;
  private shutdownRequested = false;
  private shutdownController = new AbortController();
  private offlineAbort = new AbortController();
  private backgroundPromises = new Set<Promise<unknown>>();

  start(): void {
    this.shutdownRequested = false;
    this.shutdownController = new AbortController();
    this.runtimeStarted = true;
    this.reload();
  }

  reload(): void {
    if (this.shutdownRequested) return;
    this.stopTimers();
    if (isOfflineMode()) return;

    let cfg: ReturnType<SupabaseSyncService['readConfig']>;
    try {
      cfg = this.readConfig(getDatabase());
    } catch {
      return;
    }

    if (!cfg.enabled || !cfg.configured) return;

    if (!cfg.initialBackfillDone) {
      this.runBackground(
        this.withDatabaseRequest(() => {
          this.enqueueBackfill(getDatabase());
        }),
        'initial backfill enqueue',
      );
    }

    this.runBackground(this.flushOutbox(), 'initial supabase sync flush');
    this.flushTimer = setInterval(() => {
      this.runBackground(this.flushOutbox(), 'periodic supabase sync flush');
    }, FLUSH_INTERVAL_MS);
  }

  stop(): void {
    this.stopTimers();
  }

  resumeAfterMaintenance(): void {
    if (this.runtimeStarted && !this.shutdownRequested) {
      this.reload();
    }
  }

  suspendForOfflineMode(): void {
    this.offlineAbort.abort();
    this.offlineAbort = new AbortController();
    this.stopTimers();
  }

  async shutdown(): Promise<void> {
    this.shutdownRequested = true;
    this.runtimeStarted = false;
    this.stopTimers();
    this.shutdownController.abort();
    if (this.flushPromise) {
      await Promise.allSettled([this.flushPromise]);
    }
    while (this.backgroundPromises.size > 0) {
      await Promise.allSettled([...this.backgroundPromises]);
    }
  }

  getStatus(): SupabaseSyncStatus {
    const db = getDatabase();
    const cfg = this.readConfig(db);
    const counts = this.readQueueCounts(db);
    return {
      enabled: cfg.enabled,
      configured: cfg.configured,
      supabase_url: cfg.supabaseUrl,
      store_id: cfg.storeId,
      has_token: Boolean(cfg.syncToken),
      offline_mode: isOfflineMode(),
      running: this.flushTimer !== null,
      pending_count: counts.pending,
      failed_count: counts.failed,
      last_sync_at: cfg.lastSyncAt || null,
      last_error: cfg.lastError || null,
      initial_backfill_done: cfg.initialBackfillDone,
    };
  }

  updateConfig(input: SupabaseSyncConfigInput): SupabaseSyncStatus {
    const db = getDatabase();
    const current = this.readConfig(db);

    const nextEnabled = input.enabled !== undefined ? Boolean(input.enabled) : current.enabled;
    const nextUrl =
      input.supabase_url !== undefined
        ? normalizeSupabaseUrl(input.supabase_url)
        : current.supabaseUrl;
    const nextStoreId = input.store_id !== undefined ? input.store_id.trim() : current.storeId;
    if (nextStoreId && !UUID_RE.test(nextStoreId)) {
      throw new Error('Store ID must be a valid UUID');
    }

    const tokenProvided =
      typeof input.sync_token === 'string' && input.sync_token.trim().length > 0;
    const nextToken = tokenProvided ? input.sync_token!.trim() : current.syncToken;

    if (nextEnabled && (!nextUrl || !nextStoreId || !nextToken)) {
      throw new Error('Supabase URL, Store ID, and Sync Token are required to enable sync');
    }

    const destinationChanged = nextUrl !== current.supabaseUrl || nextStoreId !== current.storeId;

    const entries: Record<string, string> = {
      supabase_sync_enabled: nextEnabled ? '1' : '0',
      supabase_url: nextUrl,
      supabase_store_id: nextStoreId,
      supabase_last_error: '',
    };
    if (tokenProvided) {
      entries.supabase_sync_token = encryptSecret(nextToken, 'SupabaseSync');
    }
    if (destinationChanged) {
      entries.supabase_initial_backfill_done = '0';
      entries.supabase_last_sync_at = '';
    }

    db.transaction(() => {
      this.upsertSettings(db, entries);
      if (destinationChanged) {
        db.prepare('DELETE FROM supabase_sync_outbox').run();
      }
      if (nextEnabled && nextUrl && nextStoreId && nextToken) {
        const shouldBackfill = destinationChanged || !current.initialBackfillDone;
        if (shouldBackfill) {
          this.enqueueBackfill(db);
        }
      }
    })();

    if (this.runtimeStarted && !this.shutdownRequested) {
      this.reload();
    }
    return this.getStatus();
  }

  async testConnection(signal?: AbortSignal): Promise<{
    ok: boolean;
    store_id: string;
    store_name: string | null;
    server_time: string;
  }> {
    assertOnlineAllowed('Supabase sync');
    const db = getDatabase();
    const cfg = this.readConfig(db);
    if (!cfg.configured) {
      throw new Error('Supabase URL, Store ID, and Sync Token must be configured first');
    }
    const res = await this.postToIngest(cfg, { ping: true }, signal);
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || data.ok !== true) {
      const msg = String(data.error || `Connection test failed (${res.status})`);
      this.upsertSettings(getDatabase(), { supabase_last_error: sanitizeErrorMessage(msg) });
      throw new Error(msg);
    }
    this.upsertSettings(getDatabase(), { supabase_last_error: '' });
    return {
      ok: true,
      store_id: String(data.store_id || cfg.storeId),
      store_name: typeof data.store_name === 'string' ? data.store_name : null,
      server_time: String(data.server_time || new Date().toISOString()),
    };
  }

  async syncNow(signal?: AbortSignal): Promise<SupabaseSyncStatus> {
    assertOnlineAllowed('Supabase sync');
    const db = getDatabase();
    const cfg = this.readConfig(db);
    if (!cfg.configured) {
      throw new Error('Supabase URL, Store ID, and Sync Token must be configured first');
    }
    await this.flushOutbox({ ignoreEnabledFlag: false, ignoreBackoff: true, signal });
    return this.getStatus();
  }

  async triggerBackfill(signal?: AbortSignal): Promise<SupabaseSyncStatus> {
    assertOnlineAllowed('Supabase sync');
    const db = getDatabase();
    const cfg = this.readConfig(db);
    if (!cfg.configured) {
      throw new Error('Supabase URL, Store ID, and Sync Token must be configured first');
    }
    db.transaction(() => {
      this.upsertSettings(db, {
        supabase_initial_backfill_done: '0',
        supabase_last_error: '',
      });
      this.enqueueBackfill(db);
    })();
    await this.flushOutbox({ ignoreEnabledFlag: true, ignoreBackoff: true, signal });
    return this.getStatus();
  }

  enqueueBackfill(db: BetterSqlite3.Database): number {
    const ts = sqliteTimestampFromMs(Date.now());
    const insertMany = (entityType: string, ids: string[]) => {
      if (ids.length === 0) return 0;
      const stmt = db.prepare(`
        INSERT INTO supabase_sync_outbox
          (entity_type, entity_id, op, status, attempt_count, change_seq, next_attempt_at, last_error, created_at, updated_at)
        VALUES (?, ?, 'upsert', 'pending', 0, 1, NULL, NULL, ?, ?)
        ON CONFLICT(entity_type, entity_id) DO UPDATE SET
          op = 'upsert',
          status = 'pending',
          attempt_count = 0,
          change_seq = supabase_sync_outbox.change_seq + 1,
          next_attempt_at = NULL,
          last_error = NULL,
          updated_at = excluded.updated_at
      `);
      for (const id of ids) {
        stmt.run(entityType, id, ts, ts);
      }
      return ids.length;
    };

    let queued = 0;
    const selectIds = (sql: string) =>
      (db.prepare(sql).all() as Array<{ id: string | number }>).map((r) => String(r.id));

    queued += insertMany('store_profile', ['default']);
    queued += insertMany('staff', selectIds('SELECT id FROM users'));
    queued += insertMany('categories', selectIds('SELECT id FROM categories'));
    queued += insertMany('products', selectIds('SELECT id FROM products'));
    queued += insertMany('payment_methods', selectIds('SELECT id FROM payment_methods'));
    queued += insertMany('customers', selectIds('SELECT id FROM customers'));
    queued += insertMany('tables', selectIds('SELECT id FROM tables'));
    queued += insertMany('orders', selectIds('SELECT id FROM orders'));
    queued += insertMany('order_items', selectIds('SELECT id FROM order_items'));
    queued += insertMany('order_item_addons', selectIds('SELECT id FROM order_item_addons'));
    queued += insertMany('bills', selectIds('SELECT id FROM bills'));

    const billItemRows = db
      .prepare('SELECT bill_id, order_item_id FROM bill_items')
      .all() as Array<{ bill_id: number; order_item_id: number }>;
    queued += insertMany(
      'bill_items',
      billItemRows.map((r) => `${r.bill_id}:${r.order_item_id}`),
    );

    queued += insertMany('refunds', selectIds('SELECT id FROM refunds'));
    queued += insertMany('cash_sessions', selectIds('SELECT id FROM cash_sessions'));
    queued += insertMany('cash_closures', selectIds('SELECT id FROM cash_closures'));
    queued += insertMany(
      'cash_drawer_movements',
      selectIds('SELECT id FROM cash_drawer_movements'),
    );
    queued += insertMany('expense_categories', selectIds('SELECT id FROM expense_categories'));
    queued += insertMany('expenses', selectIds('SELECT id FROM expenses'));
    queued += insertMany('expense_payments', selectIds('SELECT id FROM expense_payments'));
    queued += insertMany('order_audit_log', selectIds('SELECT id FROM order_audit_log'));
    return queued;
  }

  async flushOutbox(
    options: {
      ignoreEnabledFlag?: boolean;
      ignoreBackoff?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<void> {
    if (this.shutdownRequested || isOfflineMode() || isDatabaseMaintenanceActive()) return;
    if (this.flushPromise) return this.flushPromise;

    const run = this.withDatabaseRequest(async () => {
      if (this.shutdownRequested || isOfflineMode() || this.flushing) return;
      const db = getDatabase();
      const cfg = this.readConfig(db);
      if (!cfg.configured || (!cfg.enabled && !options.ignoreEnabledFlag)) return;

      this.flushing = true;
      try {
        for (let batchNum = 0; batchNum < MAX_BATCHES_PER_CYCLE; batchNum++) {
          if (this.shutdownRequested || isOfflineMode() || isDatabaseMaintenanceActive()) return;

          const currentTs = sqliteTimestampFromMs(Date.now());
          const rows = (
            options.ignoreBackoff
              ? db
                  .prepare(
                    `SELECT id, entity_type, entity_id, op, attempt_count, change_seq
                     FROM supabase_sync_outbox
                     ORDER BY id ASC
                     LIMIT ?`,
                  )
                  .all(BATCH_SIZE)
              : db
                  .prepare(
                    `SELECT id, entity_type, entity_id, op, attempt_count, change_seq
                     FROM supabase_sync_outbox
                     WHERE status = 'pending'
                        OR (status = 'failed' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
                     ORDER BY id ASC
                     LIMIT ?`,
                  )
                  .all(currentTs, BATCH_SIZE)
          ) as OutboxRow[];

          if (rows.length === 0) {
            const totalRemaining = (
              db.prepare('SELECT COUNT(*) AS cnt FROM supabase_sync_outbox').get() as {
                cnt: number;
              }
            ).cnt;
            if (totalRemaining === 0 && !cfg.initialBackfillDone) {
              this.upsertSettings(db, { supabase_initial_backfill_done: '1' });
            }
            return;
          }

          let includeStoreProfile = false;
          const mutations: Array<{
            outbox_id: number;
            entity_type: string;
            entity_id: string;
            op: 'upsert' | 'delete';
            row?: Record<string, unknown> | null;
          }> = [];

          for (const entry of rows) {
            if (entry.entity_type === 'store_profile') {
              includeStoreProfile = true;
              continue;
            }
            if (entry.op === 'delete') {
              mutations.push({
                outbox_id: entry.id,
                entity_type: entry.entity_type,
                entity_id: entry.entity_id,
                op: 'delete',
              });
              continue;
            }

            const rowData = this.readEntityRow(db, entry.entity_type, entry.entity_id);
            if (!rowData) {
              mutations.push({
                outbox_id: entry.id,
                entity_type: entry.entity_type,
                entity_id: entry.entity_id,
                op: 'delete',
              });
            } else {
              mutations.push({
                outbox_id: entry.id,
                entity_type: entry.entity_type,
                entity_id: entry.entity_id,
                op: 'upsert',
                row: rowData,
              });
            }
          }

          const payload: Record<string, unknown> = {
            batch_id: crypto.randomUUID(),
            mutations,
          };
          if (includeStoreProfile || batchNum === 0) {
            payload.store_profile = this.readStoreProfile(db);
          }

          try {
            const res = await this.postToIngest(cfg, payload, options.signal);
            const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
            if (!res.ok || data.ok !== true) {
              throw new Error(String(data.error || `Supabase sync failed (${res.status})`));
            }

            const serverTime =
              typeof data.server_time === 'string' && data.server_time
                ? data.server_time
                : new Date().toISOString();

            const appliedIdsSet = Array.isArray(data.applied_ids)
              ? new Set(
                  data.applied_ids.filter(
                    (id): id is number => typeof id === 'number' && Number.isInteger(id),
                  ),
                )
              : null;
            const appliedRows = appliedIdsSet
              ? rows.filter(
                  (entry) => entry.entity_type === 'store_profile' || appliedIdsSet.has(entry.id),
                )
              : rows;
            const rejectedRows = appliedIdsSet
              ? rows.filter(
                  (entry) => entry.entity_type !== 'store_profile' && !appliedIdsSet.has(entry.id),
                )
              : [];

            db.transaction(() => {
              const delStmt = db.prepare(
                'DELETE FROM supabase_sync_outbox WHERE id = ? AND change_seq = ?',
              );
              for (const entry of appliedRows) {
                delStmt.run(entry.id, entry.change_seq);
              }
              const remaining = (
                db.prepare('SELECT COUNT(*) AS cnt FROM supabase_sync_outbox').get() as {
                  cnt: number;
                }
              ).cnt;
              this.upsertSettings(db, {
                supabase_last_sync_at: serverTime,
                supabase_last_error:
                  rejectedRows.length > 0
                    ? sanitizeErrorMessage(
                        `${rejectedRows.length} row(s) rejected by cloud ingest validation`,
                      )
                    : '',
                ...(remaining === 0 ? { supabase_initial_backfill_done: '1' } : {}),
              });
            })();

            if (rejectedRows.length > 0) {
              this.markBatchFailed(db, rejectedRows, 'Rejected by cloud ingest validation');
              return;
            }

            if (rows.length < BATCH_SIZE) {
              return;
            }
          } catch (error) {
            if (!this.shutdownRequested) {
              const errMsg = sanitizeErrorMessage(error);
              this.markBatchFailed(db, rows, errMsg);
              log.warn('[SupabaseSync] Batch sync failed:', errMsg);
            }
            return;
          }
        }
      } finally {
        this.flushing = false;
      }
    }, options.signal);

    this.flushPromise = run.finally(() => {
      this.flushPromise = null;
    });
    return this.flushPromise;
  }

  private markBatchFailed(
    db: BetterSqlite3.Database,
    rows: OutboxRow[],
    errorMessage: string,
  ): void {
    const currentTs = sqliteTimestampFromMs(Date.now());
    db.transaction(() => {
      const stmt = db.prepare(`
        UPDATE supabase_sync_outbox
        SET status = 'failed',
            attempt_count = ?,
            next_attempt_at = ?,
            last_error = ?,
            updated_at = ?
        WHERE id = ? AND change_seq = ?
      `);
      for (const row of rows) {
        const attempts = row.attempt_count + 1;
        const delayMs = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(attempts, 6));
        const nextAttempt = sqliteTimestampFromMs(Date.now() + delayMs);
        stmt.run(attempts, nextAttempt, errorMessage, currentTs, row.id, row.change_seq);
      }
      this.upsertSettings(db, { supabase_last_error: errorMessage });
    })();
  }

  private readStoreProfile(db: BetterSqlite3.Database): Record<string, unknown> {
    const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const settings: Record<string, string> = {};
    for (const r of rows) settings[r.key] = r.value;

    let currency = (settings.currency || 'EGP').trim().toUpperCase();
    let currencySymbol = settings.currency_symbol || currency;
    let currencyFractionDigits = 2;
    let timezone = (settings.timezone || 'Africa/Cairo').trim();
    let country = settings.country || null;

    try {
      const snapshot = resolveRegionalSnapshot({
        country: settings.country,
        currency: settings.currency,
        timezone: settings.timezone,
      });
      currency = snapshot.currency;
      currencySymbol = snapshot.currencySymbol || currency;
      currencyFractionDigits = snapshot.currencyFractionDigits;
      timezone = snapshot.timezone;
      country = snapshot.country;
    } catch {
      // Unconfigured regional setup in fresh/test DB falls back to safe defaults.
    }

    return {
      business_name: settings.business_name || 'Mazag Cafe',
      business_phone: settings.business_phone || settings.phone || null,
      business_address: settings.business_address || settings.address || null,
      country,
      currency,
      currency_symbol: currencySymbol,
      currency_fraction_digits: currencyFractionDigits,
      timezone,
      business_day_start_time: tenantBusinessDayStartTime(db),
      service_model: settings.service_model || null,
    };
  }

  private readEntityRow(
    db: BetterSqlite3.Database,
    entityType: string,
    entityId: string,
  ): Record<string, unknown> | null {
    switch (entityType) {
      case 'staff':
        return (
          (db
            .prepare(
              'SELECT id, name, role, is_active, created_at, updated_at FROM users WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'categories':
        return (
          (db
            .prepare(
              'SELECT id, name, description, sort_order, is_active, parent_id, color, icon, deleted_at, created_at, updated_at FROM categories WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'products':
        return (
          (db
            .prepare(
              'SELECT id, category_id, name, price, cost, sku, barcode, sale_unit, is_active, sort_order, tax_type, tax_rate, deleted_at, created_at, updated_at FROM products WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'payment_methods':
        return (
          (db
            .prepare(
              'SELECT id, name, is_active, sort_order, created_at, updated_at FROM payment_methods WHERE id = ?',
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'customers':
        return (
          (db
            .prepare(
              'SELECT id, name, email, phone, country_code, address, is_active, created_at, updated_at FROM customers WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'tables':
        return (
          (db
            .prepare(
              'SELECT id, number, capacity, status, floor, section, position_x, position_y, is_active, reservation_customer_id, created_at, updated_at FROM tables WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'orders':
        return (
          (db
            .prepare(
              `SELECT id, order_number, table_id, customer_id, user_id, type, delivery_address,
                      expected_payment_method, delivery_note, guest_count, special_instructions,
                      packaging_charge, delivery_charge, service_charge, charges_breakdown,
                      status, release_status, scheduled_for, released_at, checkout_stage,
                      subtotal, tax_amount, tax_breakdown, tax_snapshot, discount_amount,
                      discount_type, discount_value, discount_reason, round_off, total,
                      online_platform, external_order_id, cooking_started_at, ready_at,
                      served_at, completed_at, cancelled_at, cancellation_reason,
                      created_at, updated_at
               FROM orders WHERE id = ?`,
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'order_items':
        return (
          (db
            .prepare(
              `SELECT id, order_id, product_id, product_name, product_sku, unit_price, quantity,
                      subtotal, tax_amount, tax_breakdown, tax_snapshot, tax_type, discount_amount,
                      total, variant_selection, modifier_selection, special_instructions,
                      status, voided_at, price_overridden, original_unit_price,
                      price_override_reason, price_overridden_by, price_overridden_at,
                      ingredient_cost, ingredient_cost_known, requires_kitchen,
                      created_at, updated_at
               FROM order_items WHERE id = ?`,
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'order_item_addons':
        return (
          (db
            .prepare(
              'SELECT id, order_item_id, addon_id, addon_name, price, quantity, created_at FROM order_item_addons WHERE id = ?',
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'bills':
        return (
          (db
            .prepare(
              `SELECT id, bill_number, order_id, customer_id, split_group_id, split_label,
                      subtotal, tax_amount, tax_breakdown, tax_snapshot, discount_amount,
                      discount_type, discount_value, discount_reason, delivery_charge,
                      packaging_charge, service_charge, charges_breakdown, round_off, total,
                      paid_amount, balance, payment_status, payment_details, paid_at,
                      printed_at, created_at, updated_at
               FROM bills WHERE id = ?`,
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'bill_items': {
        const [billIdStr, orderItemIdStr] = entityId.split(':');
        return (
          (db
            .prepare(
              'SELECT bill_id, order_item_id, quantity FROM bill_items WHERE bill_id = ? AND order_item_id = ?',
            )
            .get(Number(billIdStr), Number(orderItemIdStr)) as
            | Record<string, unknown>
            | undefined) ?? null
        );
      }
      case 'refunds':
        return (
          (db
            .prepare(
              'SELECT id, bill_id, order_item_id, amount_cents, method, reason, shift_id, cash_session_id, approved_by, created_by, created_at FROM refunds WHERE id = ?',
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'cash_sessions':
        return (
          (db
            .prepare(
              'SELECT id, opened_by, opened_by_name, opened_at, opening_float_cents, status, closed_at, closed_by, closure_id FROM cash_sessions WHERE id = ?',
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'cash_closures':
        return (
          (db
            .prepare(
              `SELECT id, scope, business_date, period_start, period_end, opening_float_cents,
                      expected_cash_cents, counted_cash_cents, variance_cents, pay_in_cents,
                      pay_out_cents, safe_drop_cents, gross_collected_cents, refunded_cents,
                      net_collected_cents, bill_count, refund_count, payment_methods_json,
                      staff_sales_json, tax_components_json, cash_movements_json, z_number,
                      closed_by, notes, created_at
               FROM cash_closures WHERE id = ?`,
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'cash_drawer_movements':
        return (
          (db
            .prepare(
              'SELECT id, business_date, cash_session_id, movement_type, amount_cents, reason, created_by, created_at, voided_at, voided_by, void_reason FROM cash_drawer_movements WHERE id = ?',
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      case 'expense_categories':
        return (
          (db
            .prepare(
              'SELECT id, name, is_active, created_by, updated_by, created_at, updated_at FROM expense_categories WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'expenses':
        return (
          (db
            .prepare(
              'SELECT id, category_id, category_name, description, payee, notes, amount_minor, currency_code, incurred_on, created_by, created_at, replaces_expense_id, voided_at, voided_by, void_reason FROM expenses WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'expense_payments':
        return (
          (db
            .prepare(
              'SELECT id, expense_id, amount_minor, method, business_date, reversal_of, reason, reference, cash_movement_id, created_by, created_at FROM expense_payments WHERE id = ?',
            )
            .get(entityId) as Record<string, unknown> | undefined) ?? null
        );
      case 'order_audit_log':
        return (
          (db
            .prepare(
              'SELECT id, order_id, order_item_id, actor_user_id, action, details_json, created_at FROM order_audit_log WHERE id = ?',
            )
            .get(Number(entityId)) as Record<string, unknown> | undefined) ?? null
        );
      default:
        return null;
    }
  }

  private async postToIngest(
    cfg: { supabaseUrl: string; storeId: string; syncToken: string },
    body: unknown,
    requestSignal?: AbortSignal,
  ): Promise<Response> {
    assertOnlineAllowed('Supabase sync');
    const url = `${cfg.supabaseUrl}/functions/v1/pos-sync-ingest`;
    const signals: AbortSignal[] = [
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      this.offlineAbort.signal,
      getOfflineModeAbortSignal(),
      this.shutdownController.signal,
    ];
    if (requestSignal) signals.push(requestSignal);

    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-store-id': cfg.storeId,
        'x-pos-sync-token': cfg.syncToken,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any(signals),
    });
  }

  private readConfig(db: BetterSqlite3.Database): {
    enabled: boolean;
    configured: boolean;
    supabaseUrl: string;
    storeId: string;
    syncToken: string;
    lastSyncAt: string;
    lastError: string;
    initialBackfillDone: boolean;
  } {
    const rows = db
      .prepare(
        `SELECT key, value FROM settings WHERE key IN (
          'supabase_sync_enabled',
          'supabase_url',
          'supabase_store_id',
          'supabase_sync_token',
          'supabase_last_sync_at',
          'supabase_last_error',
          'supabase_initial_backfill_done'
        )`,
      )
      .all() as Array<{ key: string; value: string }>;
    const map: Record<string, string> = {};
    for (const row of rows) map[row.key] = row.value;

    const supabaseUrl = (map.supabase_url || '').trim().replace(/\/+$/g, '');
    const storeId = (map.supabase_store_id || '').trim();
    const decryptedToken = decryptSecret(map.supabase_sync_token || '');
    const syncToken = decryptedToken.value;
    return {
      enabled: map.supabase_sync_enabled === '1',
      configured: Boolean(
        supabaseUrl && UUID_RE.test(storeId) && syncToken && !decryptedToken.unreadable,
      ),
      supabaseUrl,
      storeId,
      syncToken,
      lastSyncAt: map.supabase_last_sync_at || '',
      lastError: decryptedToken.unreadable
        ? 'Stored Supabase sync token cannot be decrypted on this machine; re-enter token'
        : map.supabase_last_error || '',
      initialBackfillDone: map.supabase_initial_backfill_done === '1',
    };
  }

  private readQueueCounts(db: BetterSqlite3.Database): { pending: number; failed: number } {
    try {
      const pending = (
        db
          .prepare("SELECT COUNT(*) AS cnt FROM supabase_sync_outbox WHERE status = 'pending'")
          .get() as { cnt: number }
      ).cnt;
      const failed = (
        db
          .prepare("SELECT COUNT(*) AS cnt FROM supabase_sync_outbox WHERE status = 'failed'")
          .get() as { cnt: number }
      ).cnt;
      return { pending, failed };
    } catch {
      return { pending: 0, failed: 0 };
    }
  }

  private upsertSettings(db: BetterSqlite3.Database, entries: Record<string, string>): void {
    const stmt = db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    const ts = now();
    for (const [key, value] of Object.entries(entries)) {
      stmt.run(key, value, ts);
    }
  }

  private stopTimers(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private withDatabaseRequest<T>(
    operation: () => T | Promise<T>,
    requestSignal?: AbortSignal,
  ): Promise<T> {
    const signal = requestSignal
      ? AbortSignal.any([this.shutdownController.signal, requestSignal])
      : this.shutdownController.signal;
    return withDatabaseRequest(operation, signal);
  }

  private runBackground<T>(operation: Promise<T>, label: string): void {
    const tracked = operation.catch((error) => {
      if (
        this.shutdownRequested ||
        (error as { code?: unknown })?.code === 'ERR_SHUTDOWN_ABORTED'
      ) {
        return;
      }
      log.warn(`[SupabaseSync] ${label} failed:`, sanitizeErrorMessage(error));
    });
    this.backgroundPromises.add(tracked);
    void tracked.finally(() => this.backgroundPromises.delete(tracked));
  }
}

export const supabaseSync = new SupabaseSyncService();
registerDatabaseMaintenanceStartListener(() => supabaseSync.stop());
registerDatabaseMaintenanceEndListener(() => supabaseSync.resumeAfterMaintenance());
