import type BetterSqlite3 from 'better-sqlite3';
import log from 'electron-log';
import {
  getDatabase,
  isDatabaseMaintenanceActive,
  now,
  parseDbTimestamp,
  registerDatabaseMaintenanceEndListener,
  registerDatabaseMaintenanceStartListener,
  withDatabaseRequest,
} from '../db';
import { formatMoney, resolveRegionalSnapshot } from '../countries';
import { assertOnlineAllowed, getOfflineModeAbortSignal, isOfflineMode } from './offline-mode';
import { decryptSecret, encryptSecret } from '../security/safe-secret';

const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const FLUSH_INTERVAL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 10_000;
const BATCH_SIZE = 20;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_RETRY_ATTEMPTS = 10;
const DELAYED_DELIVERY_THRESHOLD_MS = 60_000;
const MAX_TELEGRAM_MESSAGE_CHARS = 4096;
const MAX_DISPLAYED_ITEMS = 15;

function isPermanentRowTelegramError(httpStatus: number | undefined): boolean {
  return httpStatus === 400 || httpStatus === 413 || httpStatus === 414 || httpStatus === 422;
}

function truncateRawText(value: string, maxLen: number): string {
  const text = String(value ?? '');
  if (text.length <= maxLen) return text;
  if (maxLen <= 3) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 3)}...`;
}

const BOT_TOKEN_RE = /^\d{5,20}:[A-Za-z0-9_-]{20,}$/;
const CHAT_ID_RE = /^-?\d{5,20}$|^@[A-Za-z][A-Za-z0-9_]{3,31}$/;
const DELAYED_SUFFIX = '\n⏳ <i>(تم الإرسال بعد عودة الاتصال بالإنترنت)</i>';
const ONGOING_ORDER_STATUSES = new Set(['pending', 'preparing', 'ready', 'served']);

let telegramApiBaseOverride: string | null = null;

/** Overrides Telegram Bot API base URL for unit/integration tests. */
export function setTelegramApiBaseUrlForTests(url: string | null): void {
  telegramApiBaseOverride = url ? url.trim().replace(/\/+$/g, '') : null;
}

function getTelegramApiBaseUrl(): string {
  return telegramApiBaseOverride || DEFAULT_TELEGRAM_API_BASE;
}

/** Redacts bot tokens and URLs before logging or persisting error strings. */
export function sanitizeTelegramError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Telegram request failed');
  return raw
    .replace(/bot\d+:[A-Za-z0-9_-]+/gi, 'bot[redacted]')
    .replace(/\b\d{5,20}:[A-Za-z0-9_-]{20,}\b/g, '[redacted-token]')
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .slice(0, 240);
}

/** Escapes special HTML characters for Telegram HTML parse mode. */
export function escapeTelegramHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sqliteTimestampFromMs(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

function parseOutboxCreatedAtMs(raw: string): number {
  const parsed = parseDbTimestamp(raw);
  if (parsed && !Number.isNaN(parsed.getTime())) return parsed.getTime();
  const fallback = Date.parse(raw);
  return Number.isNaN(fallback) ? Date.now() : fallback;
}

const ORDER_TYPE_AR: Record<string, string> = {
  dine_in: 'صالة',
  takeaway: 'تيك أواي',
  delivery: 'دليفري',
  online: 'أونلاين',
};

const ORDER_STATUS_AR: Record<string, string> = {
  pending: 'قيد الانتظار',
  preparing: 'قيد التحضير',
  ready: 'جاهز',
  served: 'تم التقديم',
};

const ROLE_AR: Record<string, string> = {
  owner: 'المالك',
  manager: 'مدير',
  cashier: 'كاشير',
  server: 'ويتر',
  chef: 'شيف',
};

export interface TelegramAlertsConfigInput {
  enabled?: boolean;
  bot_token?: string;
  clear_bot_token?: boolean;
  admin_chat_id?: string;
}

export interface TelegramAlertsStatus {
  enabled: boolean;
  configured: boolean;
  admin_chat_id: string;
  has_bot_token: boolean;
  token_unreadable: boolean;
  offline_mode: boolean;
  running: boolean;
  pending_count: number;
  failed_count: number;
  dead_count?: number;
  last_sent_at: string | null;
  last_error: string | null;
}

export interface CancelledOrderNotificationInput {
  orderId: number | string;
  orderNumber: string;
  orderType: string;
  previousStatus: string;
  tableName?: string | null;
  originalTotal: number;
  items: Array<{ product_name?: string; quantity?: number; total?: number; status?: string }>;
  actorUserId?: string | null;
  approvedByUserId?: string | null;
  reason?: string | null;
  cancelledAt?: string | null;
  source: 'order_status' | 'last_item_cancel';
}

interface OutboxRow {
  id: number;
  event_key: string;
  message_text: string;
  attempt_count: number;
  created_at: string;
}

interface TelegramApiResponse {
  ok?: boolean;
  description?: string;
  parameters?: { retry_after?: number };
  result?: { message_id?: number };
}

function formatTotalForMessage(amount: number, settingsMap: Record<string, string>): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  try {
    const snapshot = resolveRegionalSnapshot({
      country: settingsMap.country,
      currency: settingsMap.currency,
      timezone: settingsMap.timezone,
    });
    return formatMoney(safeAmount, snapshot.currency, snapshot.locale);
  } catch {
    const currency = (settingsMap.currency || 'EGP').trim().toUpperCase();
    return `${safeAmount.toFixed(2)} ${currency}`;
  }
}

function formatCancelledTime(rawIso: string | null | undefined, timezone: string): string {
  const targetDate = rawIso ? parseDbTimestamp(rawIso) || new Date(rawIso) : new Date();
  if (Number.isNaN(targetDate.getTime())) {
    return rawIso || now();
  }
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: timezone || 'Africa/Cairo',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(targetDate);
  } catch {
    return targetDate.toISOString();
  }
}

function truncateTelegramHtml(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const suffix = '\n...';
  const budget = Math.max(0, maxChars - suffix.length);
  const lines = text.split('\n');
  let kept = '';
  for (const line of lines) {
    const candidate = kept ? `${kept}\n${line}` : line;
    if (candidate.length > budget) break;
    kept = candidate;
  }
  if (kept) {
    return `${kept}${suffix}`;
  }
  // Fallback if even the first line exceeds budget: strip HTML tags and step back from broken entities.
  const plain = text.replace(/<[^>]*>/g, '');
  let sliced = plain.slice(0, budget);
  const ampIdx = sliced.lastIndexOf('&');
  if (ampIdx !== -1 && sliced.indexOf(';', ampIdx) === -1) {
    sliced = sliced.slice(0, ampIdx);
  }
  return `${sliced}${suffix}`;
}

/** Formats an Arabic HTML alert message describing a cancelled ongoing order. */
export function formatOrderCancelledTelegramMessage(
  db: BetterSqlite3.Database,
  input: CancelledOrderNotificationInput,
): string {
  const settingRows = db
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('business_name', 'timezone', 'country', 'currency')",
    )
    .all() as Array<{ key: string; value: string }>;
  const settingsMap: Record<string, string> = {};
  for (const row of settingRows) settingsMap[row.key] = row.value;

  const businessName = (settingsMap.business_name || '').trim();
  const timezone = (settingsMap.timezone || 'Africa/Cairo').trim();

  const actor = input.actorUserId
    ? (db.prepare('SELECT name, role FROM users WHERE id = ?').get(input.actorUserId) as
        | { name?: string; role?: string }
        | undefined)
    : undefined;
  const approver = input.approvedByUserId
    ? (db.prepare('SELECT name FROM users WHERE id = ?').get(input.approvedByUserId) as
        | { name?: string }
        | undefined)
    : undefined;

  const orderNumber = escapeTelegramHtml(
    truncateRawText(String(input.orderNumber || input.orderId), 40),
  );
  const typeLabel = ORDER_TYPE_AR[input.orderType] || input.orderType || 'غير محدد';
  const statusLabel =
    ORDER_STATUS_AR[String(input.previousStatus || '').toLowerCase()] || input.previousStatus;
  const tableLabel = input.tableName
    ? ` (طاولة ${escapeTelegramHtml(truncateRawText(input.tableName, 40))})`
    : '';
  const totalLabel = escapeTelegramHtml(formatTotalForMessage(input.originalTotal, settingsMap));

  const actorName = actor?.name ? escapeTelegramHtml(truncateRawText(actor.name, 60)) : 'غير معروف';
  const actorRole = actor?.role ? ROLE_AR[actor.role] || actor.role : '';
  const actorLine = actorRole ? `${actorName} (${escapeTelegramHtml(actorRole)})` : actorName;

  const reasonText = truncateRawText(
    input.reason && input.reason.trim() ? input.reason.trim() : 'غير محدد',
    400,
  );
  const formattedTime = escapeTelegramHtml(formatCancelledTime(input.cancelledAt, timezone));

  const safeBusinessName = truncateRawText(businessName, 80);
  const header = safeBusinessName
    ? `🚨 <b>تنبيه إلغاء طلب جاري</b> — <b>${escapeTelegramHtml(safeBusinessName)}</b>`
    : '🚨 <b>تنبيه إلغاء طلب جاري</b>';

  const lines: string[] = [
    header,
    `🧾 <b>رقم الطلب:</b> #${orderNumber}`,
    `📍 <b>النوع:</b> ${escapeTelegramHtml(typeLabel)}${tableLabel}`,
    `🔄 <b>الحالة قبل الإلغاء:</b> ${escapeTelegramHtml(statusLabel)}`,
    `💰 <b>الإجمالي:</b> ${totalLabel}`,
    `👤 <b>بواسطة:</b> ${actorLine}`,
  ];

  if (approver?.name) {
    lines.push(
      `🔑 <b>موافقة المدير:</b> ${escapeTelegramHtml(truncateRawText(approver.name, 60))}`,
    );
  }

  lines.push(`📝 <b>السبب:</b> ${escapeTelegramHtml(reasonText)}`);
  lines.push(`🕒 <b>الوقت:</b> ${formattedTime}`);

  const visibleItems = (input.items || []).filter((item) => item?.status !== 'void_adjustment');
  if (visibleItems.length > 0) {
    lines.push('');
    lines.push('📦 <b>الأصناف:</b>');
    const shown = visibleItems.slice(0, MAX_DISPLAYED_ITEMS);
    for (const item of shown) {
      const qty = Number(item.quantity ?? 1);
      const name = escapeTelegramHtml(truncateRawText(String(item.product_name || 'صنف'), 100));
      lines.push(`• ${qty}× ${name}`);
    }
    const remaining = visibleItems.length - shown.length;
    if (remaining > 0) {
      lines.push(`• ... و ${remaining} أصناف أخرى`);
    }
  }

  // Reserve space for the delayed-delivery suffix if the alert waits offline.
  return truncateTelegramHtml(
    lines.join('\n'),
    MAX_TELEGRAM_MESSAGE_CHARS - DELAYED_SUFFIX.length - 8,
  );
}

/** Manages Telegram admin alerts with durable SQLite outbox buffering when offline. */
export class TelegramAlertsService {
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private flushPromise: Promise<void> | null = null;
  private activeFlushIgnoreBackoff = false;
  private activeFlushIgnoreEnabled = false;
  private flushing = false;
  private configEpoch = 0;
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

    let cfg: ReturnType<TelegramAlertsService['readConfig']>;
    try {
      cfg = this.readConfig(getDatabase());
    } catch {
      return;
    }

    if (!cfg.enabled || !cfg.configured) return;

    this.runBackground(this.flushOutbox(), 'initial telegram alert flush');
    this.flushTimer = setInterval(() => {
      this.runBackground(this.flushOutbox(), 'periodic telegram alert flush');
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

  getStatus(): TelegramAlertsStatus {
    const db = getDatabase();
    const cfg = this.readConfig(db);
    const counts = this.readQueueCounts(db);
    return {
      enabled: cfg.enabled,
      configured: cfg.configured,
      admin_chat_id: cfg.adminChatId,
      has_bot_token: cfg.hasBotToken,
      token_unreadable: cfg.tokenUnreadable,
      offline_mode: isOfflineMode(),
      running: this.flushTimer !== null,
      pending_count: counts.pending,
      failed_count: counts.failed,
      dead_count: counts.dead,
      last_sent_at: cfg.lastSentAt || null,
      last_error: cfg.lastError || null,
    };
  }

  updateConfig(input: TelegramAlertsConfigInput): TelegramAlertsStatus {
    const db = getDatabase();
    const current = this.readConfig(db);

    const clearToken = input.clear_bot_token === true;
    const tokenProvided = typeof input.bot_token === 'string' && input.bot_token.trim().length > 0;
    const nextRawToken = clearToken
      ? tokenProvided
        ? input.bot_token!.trim()
        : ''
      : tokenProvided
        ? input.bot_token!.trim()
        : current.botToken;

    if (tokenProvided && !BOT_TOKEN_RE.test(nextRawToken)) {
      throw new Error('Invalid Telegram Bot Token format');
    }

    const nextChatId =
      input.admin_chat_id !== undefined ? input.admin_chat_id.trim() : current.adminChatId;
    if (nextChatId && !CHAT_ID_RE.test(nextChatId)) {
      throw new Error('Invalid Telegram Admin Chat ID format');
    }

    let nextEnabled = input.enabled !== undefined ? Boolean(input.enabled) : current.enabled;
    if (clearToken && !tokenProvided) {
      nextEnabled = false;
    }

    if (nextEnabled && (!nextRawToken || !nextChatId)) {
      throw new Error('Telegram Bot Token and Admin Chat ID are required to enable alerts');
    }

    const entries: Record<string, string> = {
      telegram_alerts_enabled: nextEnabled ? '1' : '0',
      telegram_admin_chat_id: nextChatId,
      telegram_last_error: '',
    };
    if (clearToken && !tokenProvided) {
      entries.telegram_bot_token = '';
    } else if (tokenProvided) {
      entries.telegram_bot_token = encryptSecret(nextRawToken, 'TelegramAlerts');
    }

    const credentialsChanged =
      (tokenProvided && nextRawToken !== current.botToken) || nextChatId !== current.adminChatId;

    db.transaction(() => {
      this.upsertSettings(db, entries);
      this.configEpoch += 1;
      if (credentialsChanged) {
        db.prepare(
          `UPDATE telegram_notification_outbox
           SET status = 'pending', next_attempt_at = NULL, last_error = NULL, updated_at = ?`,
        ).run(sqliteTimestampFromMs(Date.now()));
      }
    })();

    if (this.runtimeStarted && !this.shutdownRequested) {
      this.reload();
    }
    return this.getStatus();
  }

  /**
   * Persists an ongoing-order cancellation alert into the local SQLite outbox.
   * Safe to call inside the order cancellation transaction.
   */
  enqueueOrderCancelled(
    db: BetterSqlite3.Database,
    input: CancelledOrderNotificationInput,
  ): boolean {
    const prevStatus = String(input.previousStatus || '').toLowerCase();
    if (!ONGOING_ORDER_STATUSES.has(prevStatus)) {
      return false;
    }

    const cfg = this.readConfig(db);
    if (!cfg.enabled || !cfg.configured) {
      return false;
    }

    const messageText = formatOrderCancelledTelegramMessage(db, input);
    const eventKey = `order_cancelled:${String(input.orderId)}`;
    const payloadJson = JSON.stringify({
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      orderType: input.orderType,
      previousStatus: input.previousStatus,
      tableName: input.tableName ?? null,
      originalTotal: input.originalTotal,
      actorUserId: input.actorUserId ?? null,
      approvedByUserId: input.approvedByUserId ?? null,
      reason: input.reason ?? null,
      cancelledAt: input.cancelledAt ?? null,
      source: input.source,
    });
    const ts = sqliteTimestampFromMs(Date.now());
    const numericOrderId = Number.isFinite(Number(input.orderId)) ? Number(input.orderId) : null;

    const info = db
      .prepare(
        `INSERT OR IGNORE INTO telegram_notification_outbox (
           event_key, event_type, order_id, order_number, payload_json, message_text,
           status, attempt_count, next_attempt_at, last_error, created_at, updated_at
         ) VALUES (?, 'order_cancelled', ?, ?, ?, ?, 'pending', 0, NULL, NULL, ?, ?)`,
      )
      .run(
        eventKey,
        numericOrderId,
        String(input.orderNumber || input.orderId),
        payloadJson,
        messageText,
        ts,
        ts,
      );

    return info.changes > 0;
  }

  triggerFlush(): void {
    if (this.shutdownRequested || isOfflineMode() || isDatabaseMaintenanceActive()) return;
    this.runBackground(this.flushOutbox(), 'immediate telegram alert flush');
  }

  async flushNow(signal?: AbortSignal): Promise<TelegramAlertsStatus> {
    assertOnlineAllowed('Telegram alerts');
    const db = getDatabase();
    const cfg = this.readConfig(db);
    if (!cfg.configured) {
      throw Object.assign(
        new Error('Telegram Bot Token and Admin Chat ID must be configured first'),
        { statusCode: 400 },
      );
    }
    await this.flushOutbox({ ignoreEnabledFlag: false, ignoreBackoff: true, signal });
    return this.getStatus();
  }

  async testNotification(signal?: AbortSignal): Promise<{
    ok: true;
    message_id: number | null;
    sent_at: string;
  }> {
    assertOnlineAllowed('Telegram alerts');
    const db = getDatabase();
    const cfg = this.readConfig(db);
    if (!cfg.configured) {
      throw Object.assign(
        new Error('Telegram Bot Token and Admin Chat ID must be configured first'),
        { statusCode: 400 },
      );
    }

    const businessRow = db
      .prepare("SELECT value FROM settings WHERE key = 'business_name'")
      .get() as { value?: string } | undefined;
    const businessName = (businessRow?.value || '').trim();
    const text = [
      businessName
        ? `✅ <b>رسالة تجريبية — ${escapeTelegramHtml(businessName)}</b>`
        : '✅ <b>رسالة تجريبية — إشعارات تيليجرام</b>',
      'تم ربط تنبيهات إلغاء الطلبات الجارية بنجاح.',
      'سيتم إرسال إشعار تلقائي إلى هذه المحادثة عند إلغاء أي طلب جاري لم يكتمل.',
    ].join('\n');

    try {
      const result = await this.sendTelegramMessage(cfg.botToken, cfg.adminChatId, text, signal);
      const sentAt = now();
      this.upsertSettings(getDatabase(), {
        telegram_last_sent_at: sentAt,
        telegram_last_error: '',
      });
      return {
        ok: true,
        message_id: result.messageId,
        sent_at: sentAt,
      };
    } catch (error) {
      const sanitized = sanitizeTelegramError(error);
      try {
        this.upsertSettings(getDatabase(), { telegram_last_error: sanitized });
      } catch {}
      throw Object.assign(new Error(sanitized), {
        code: (error as { code?: string })?.code,
      });
    }
  }

  async flushOutbox(
    options: {
      ignoreEnabledFlag?: boolean;
      ignoreBackoff?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<void> {
    if (this.shutdownRequested || isOfflineMode() || isDatabaseMaintenanceActive()) return;
    while (this.flushPromise) {
      if (
        (!options.ignoreBackoff || this.activeFlushIgnoreBackoff) &&
        (!options.ignoreEnabledFlag || this.activeFlushIgnoreEnabled)
      ) {
        return this.flushPromise;
      }
      await this.flushPromise.catch(() => {});
      if (this.shutdownRequested || isOfflineMode() || isDatabaseMaintenanceActive()) return;
    }

    this.activeFlushIgnoreBackoff = Boolean(options.ignoreBackoff);
    this.activeFlushIgnoreEnabled = Boolean(options.ignoreEnabledFlag);

    const run = this.withDatabaseRequest(async () => {
      if (this.shutdownRequested || isOfflineMode() || this.flushing) return;
      const runConfigEpoch = this.configEpoch;
      const db = getDatabase();
      const cfg = this.readConfig(db);
      if (!cfg.configured || (!cfg.enabled && !options.ignoreEnabledFlag)) return;

      this.flushing = true;
      try {
        while (
          !this.shutdownRequested &&
          !isOfflineMode() &&
          !isDatabaseMaintenanceActive() &&
          runConfigEpoch === this.configEpoch
        ) {
          const currentTs = sqliteTimestampFromMs(Date.now());
          const rows = (
            options.ignoreBackoff
              ? db
                  .prepare(
                    `SELECT id, event_key, message_text, attempt_count, created_at
                     FROM telegram_notification_outbox
                     WHERE status IN ('pending', 'failed')
                     ORDER BY id ASC
                     LIMIT ?`,
                  )
                  .all(BATCH_SIZE)
              : db
                  .prepare(
                    `SELECT id, event_key, message_text, attempt_count, created_at
                     FROM telegram_notification_outbox
                     WHERE status = 'pending'
                        OR (status = 'failed' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
                     ORDER BY id ASC
                     LIMIT ?`,
                  )
                  .all(currentTs, BATCH_SIZE)
          ) as OutboxRow[];

          if (rows.length === 0) return;

          for (const row of rows) {
            if (
              this.shutdownRequested ||
              isOfflineMode() ||
              isDatabaseMaintenanceActive() ||
              runConfigEpoch !== this.configEpoch
            ) {
              return;
            }
            const ageMs = Date.now() - parseOutboxCreatedAtMs(row.created_at);
            const textToSend =
              ageMs > DELAYED_DELIVERY_THRESHOLD_MS && !row.message_text.includes(DELAYED_SUFFIX)
                ? truncateTelegramHtml(
                    `${row.message_text}${DELAYED_SUFFIX}`,
                    MAX_TELEGRAM_MESSAGE_CHARS,
                  )
                : row.message_text;

            try {
              await this.sendTelegramMessage(
                cfg.botToken,
                cfg.adminChatId,
                textToSend,
                options.signal,
              );
              if (runConfigEpoch !== this.configEpoch) return;
              db.transaction(() => {
                db.prepare('DELETE FROM telegram_notification_outbox WHERE id = ?').run(row.id);
                this.upsertSettings(db, {
                  telegram_last_sent_at: now(),
                  telegram_last_error: '',
                });
              })();
            } catch (error) {
              const httpStatus = (error as { httpStatus?: number })?.httpStatus;
              const retryAfterSec = (error as { retryAfterSec?: number })?.retryAfterSec;
              const errMsg = sanitizeTelegramError(error);
              const permanent = isPermanentRowTelegramError(httpStatus);
              if (!this.shutdownRequested) {
                const markedDead = this.markRowFailed(db, row, errMsg, {
                  retryAfterSec,
                  permanent,
                  configEpoch: runConfigEpoch,
                });
                log.warn('[TelegramAlerts] Outbox delivery failed:', errMsg);
                if (markedDead) {
                  // Do not let a permanently undeliverable row block subsequent alerts in the queue.
                  continue;
                }
              }
              return;
            }
          }

          if (rows.length < BATCH_SIZE) return;
        }
      } finally {
        this.flushing = false;
      }
    }, options.signal);

    this.flushPromise = run.finally(() => {
      this.flushPromise = null;
      this.activeFlushIgnoreBackoff = false;
      this.activeFlushIgnoreEnabled = false;
    });
    return this.flushPromise;
  }

  private async sendTelegramMessage(
    botToken: string,
    chatId: string,
    htmlText: string,
    requestSignal?: AbortSignal,
  ): Promise<{ messageId: number | null }> {
    assertOnlineAllowed('Telegram alerts');
    const url = `${getTelegramApiBaseUrl()}/bot${encodeURIComponent(botToken)}/sendMessage`;
    const signals: AbortSignal[] = [
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      this.offlineAbort.signal,
      getOfflineModeAbortSignal(),
      this.shutdownController.signal,
    ];
    if (requestSignal) signals.push(requestSignal);

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.any(signals),
    });

    const data = (await res.json().catch(() => ({}))) as TelegramApiResponse;
    if (!res.ok || data.ok !== true) {
      const retryAfterSec =
        typeof data.parameters?.retry_after === 'number' && data.parameters.retry_after > 0
          ? data.parameters.retry_after
          : undefined;
      const err = new Error(data.description || `Telegram API error (${res.status})`) as Error & {
        retryAfterSec?: number;
        httpStatus?: number;
      };
      err.httpStatus = res.status;
      if (retryAfterSec !== undefined) err.retryAfterSec = retryAfterSec;
      throw err;
    }

    return {
      messageId: typeof data.result?.message_id === 'number' ? data.result.message_id : null,
    };
  }

  private markRowFailed(
    db: BetterSqlite3.Database,
    row: OutboxRow,
    errorMessage: string,
    opts: {
      retryAfterSec?: number;
      permanent?: boolean;
      configEpoch?: number;
    } = {},
  ): boolean {
    if (opts.configEpoch !== undefined && opts.configEpoch !== this.configEpoch) {
      return false;
    }
    const attempts = row.attempt_count + 1;
    const isDead = Boolean(opts.permanent) || attempts >= MAX_RETRY_ATTEMPTS;
    const nextStatus = isDead ? 'dead' : 'failed';
    const delayMs =
      opts.retryAfterSec !== undefined
        ? Math.max(1_000, Math.min(MAX_BACKOFF_MS, opts.retryAfterSec * 1000))
        : Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(attempts, 5));
    const nowMs = Date.now();
    const currentTs = sqliteTimestampFromMs(nowMs);
    const nextAttempt = isDead ? null : sqliteTimestampFromMs(nowMs + delayMs);

    db.transaction(() => {
      db.prepare(
        `UPDATE telegram_notification_outbox
         SET status = ?,
             attempt_count = ?,
             next_attempt_at = ?,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(nextStatus, attempts, nextAttempt, errorMessage, currentTs, row.id);
      this.upsertSettings(db, { telegram_last_error: errorMessage });
    })();
    return isDead;
  }

  private readConfig(db: BetterSqlite3.Database): {
    enabled: boolean;
    configured: boolean;
    botToken: string;
    hasBotToken: boolean;
    tokenUnreadable: boolean;
    adminChatId: string;
    lastSentAt: string;
    lastError: string;
  } {
    const rows = db
      .prepare(
        `SELECT key, value FROM settings WHERE key IN (
          'telegram_alerts_enabled',
          'telegram_bot_token',
          'telegram_admin_chat_id',
          'telegram_last_sent_at',
          'telegram_last_error'
        )`,
      )
      .all() as Array<{ key: string; value: string }>;
    const map: Record<string, string> = {};
    for (const row of rows) map[row.key] = row.value;

    const rawStoredToken = (map.telegram_bot_token || '').trim();
    const decrypted = decryptSecret(rawStoredToken);
    const adminChatId = (map.telegram_admin_chat_id || '').trim();
    const hasBotToken = Boolean(rawStoredToken) && !decrypted.unreadable;

    return {
      enabled: map.telegram_alerts_enabled === '1',
      configured: Boolean(decrypted.value && adminChatId),
      botToken: decrypted.value,
      hasBotToken,
      tokenUnreadable: decrypted.unreadable,
      adminChatId,
      lastSentAt: map.telegram_last_sent_at || '',
      lastError: map.telegram_last_error || '',
    };
  }

  private readQueueCounts(db: BetterSqlite3.Database): {
    pending: number;
    failed: number;
    dead: number;
  } {
    try {
      const pending = (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM telegram_notification_outbox WHERE status = 'pending'",
          )
          .get() as { cnt: number }
      ).cnt;
      const retryableFailed = (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM telegram_notification_outbox WHERE status = 'failed'",
          )
          .get() as { cnt: number }
      ).cnt;
      const dead = (
        db
          .prepare("SELECT COUNT(*) AS cnt FROM telegram_notification_outbox WHERE status = 'dead'")
          .get() as { cnt: number }
      ).cnt;
      return { pending, failed: retryableFailed + dead, dead };
    } catch {
      return { pending: 0, failed: 0, dead: 0 };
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
      log.warn(`[TelegramAlerts] ${label} failed:`, sanitizeTelegramError(error));
    });
    this.backgroundPromises.add(tracked);
    void tracked.finally(() => this.backgroundPromises.delete(tracked));
  }
}

export const telegramAlerts = new TelegramAlertsService();
registerDatabaseMaintenanceStartListener(() => telegramAlerts.stop());
registerDatabaseMaintenanceEndListener(() => telegramAlerts.resumeAfterMaintenance());
