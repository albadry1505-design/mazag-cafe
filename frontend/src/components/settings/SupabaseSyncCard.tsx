'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale } from 'use-intl';
import toast from 'react-hot-toast';
import {
  CheckCircle2,
  CloudOff,
  Database,
  History,
  Loader2,
  RefreshCw,
  Save,
  Wifi,
} from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Toggle } from '@/components/settings/Toggle';
import { Ltr } from '@/components/layout/Ltr';
import { useFormatDate } from '@/hooks/useFormatDate';

interface SupabaseSyncStatusResponse {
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

const LABELS = {
  ar: {
    title: 'المزامنة السحابية مع Supabase (لوحة الإدارة Read-Only)',
    subtitle:
      'نقل الطلبات والطاولات والفواتير والورديات والمصروفات تلقائياً من SQLite إلى Supabase فور توفر الإنترنت لمتابعة الإدارة بصلاحية قراءة فقط (بدون المخزون أو حضور الموظفين).',
    enableToggle: 'تفعيل المزامنة التلقائية مع Supabase',
    enableHint:
      'يعمل الكاشير محلياً بدون توقف، ويُرفع أي تغيير إلى السحابة تلقائياً كل 3 ثوانٍ عند الاتصال بالإنترنت.',
    urlLabel: 'رابط مشروع Supabase',
    urlPlaceholder: 'https://your-project.supabase.co',
    storeIdLabel: 'معرّف المحل (Store ID)',
    storeIdPlaceholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
    tokenLabel: 'رمز المزامنة السري (Sync Token)',
    tokenSavedPlaceholder: '•••••••••••• (محفوظ — اتركه فارغاً للإبقاء على الرمز الحالي)',
    tokenPlaceholder: 'أدخل رمز المزامنة السري الخاص بالمحل',
    saveBtn: 'حفظ الإعدادات',
    testBtn: 'اختبار الاتصال',
    syncNowBtn: 'مزامنة الآن',
    backfillBtn: 'رفع البيانات السابقة بالكامل',
    statusConnected: 'المزامنة نشطة',
    statusPausedOffline: 'متوقفة (وضع عدم الاتصال مفعّل)',
    statusDisabled: 'معطّلة',
    pendingLabel: 'بانتظار الرفع',
    failedLabel: 'محاولات متأخرة',
    lastSyncLabel: 'آخر مزامنة ناجحة',
    neverSynced: 'لم تتم المزامنة بعد',
    backfillLabel: 'نقل البيانات التاريخية',
    backfillDone: 'مكتمل',
    backfillPending: 'قيد الانتظار',
    savedToast: 'تم حفظ إعدادات مزامنة Supabase',
    saveErrorToast: 'تعذر حفظ إعدادات مزامنة Supabase',
    testSuccessToast: 'تم الاتصال بنجاح مع Supabase',
    testErrorToast: 'فشل الاتصال بـ Supabase',
    syncDoneToast: 'تمت مزامنة الطابور بنجاح',
    backfillToast: 'تمت جدولة ورفع البيانات التاريخية',
  },
  en: {
    title: 'Supabase Cloud Sync (Read-Only Management Portal)',
    subtitle:
      'Automatically syncs orders, live tables, bills, cash shifts/closures, and expenses from local SQLite to Supabase when online for read-only management reporting (excludes inventory & staff attendance).',
    enableToggle: 'Enable automatic Supabase sync',
    enableHint:
      'POS stays 100% offline-first; changes queue locally and flush automatically every 3 seconds when internet is available.',
    urlLabel: 'Supabase Project URL',
    urlPlaceholder: 'https://your-project.supabase.co',
    storeIdLabel: 'Store ID (UUID)',
    storeIdPlaceholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
    tokenLabel: 'Store Sync Token',
    tokenSavedPlaceholder: '•••••••••••• (saved — leave blank to keep current token)',
    tokenPlaceholder: 'Enter store sync token',
    saveBtn: 'Save Settings',
    testBtn: 'Test Connection',
    syncNowBtn: 'Sync Now',
    backfillBtn: 'Sync All Historical Data',
    statusConnected: 'Sync Active',
    statusPausedOffline: 'Paused (Offline Mode is On)',
    statusDisabled: 'Disabled',
    pendingLabel: 'Pending Queue',
    failedLabel: 'Retrying',
    lastSyncLabel: 'Last Synced',
    neverSynced: 'Not synced yet',
    backfillLabel: 'Historical Backfill',
    backfillDone: 'Completed',
    backfillPending: 'Pending',
    savedToast: 'Supabase sync settings saved',
    saveErrorToast: 'Failed to save Supabase sync settings',
    testSuccessToast: 'Connected to Supabase successfully',
    testErrorToast: 'Supabase connection test failed',
    syncDoneToast: 'Sync queue flushed',
    backfillToast: 'Historical backfill completed',
  },
} as const;

export function SupabaseSyncCard({ canManage }: { canManage: boolean }) {
  const locale = useLocale();
  const t = locale.startsWith('ar') ? LABELS.ar : LABELS.en;
  const { formatDateTime } = useFormatDate();

  const [status, setStatus] = useState<SupabaseSyncStatusResponse | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [storeId, setStoreId] = useState('');
  const [syncToken, setSyncToken] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [backfilling, setBackfilling] = useState(false);

  const applyStatus = useCallback((data: SupabaseSyncStatusResponse, resetTokenField = false) => {
    setStatus(data);
    setEnabled(Boolean(data.enabled));
    setSupabaseUrl(data.supabase_url || '');
    setStoreId(data.store_id || '');
    if (resetTokenField) setSyncToken('');
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const { data } = await api.get<SupabaseSyncStatusResponse>('/supabase-sync/status');
      applyStatus(data);
    } catch {
      // Ignore transient read errors
    } finally {
      setLoading(false);
    }
  }, [applyStatus]);

  useEffect(() => {
    let active = true;
    api
      .get<SupabaseSyncStatusResponse>('/supabase-sync/status')
      .then(({ data }) => {
        if (active) applyStatus(data);
      })
      .catch(() => {
        // Ignore transient read errors
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyStatus]);

  const handleSave = async (nextEnabledOverride?: boolean) => {
    if (!canManage) return;
    setSaving(true);
    try {
      const { data } = await api.put<SupabaseSyncStatusResponse>('/supabase-sync/config', {
        enabled: nextEnabledOverride ?? enabled,
        supabase_url: supabaseUrl.trim(),
        store_id: storeId.trim(),
        ...(syncToken.trim() ? { sync_token: syncToken.trim() } : {}),
      });
      applyStatus(data, true);
      toast.success(t.savedToast);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(msg || t.saveErrorToast);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!canManage) return;
    setTesting(true);
    try {
      const { data } = await api.post<{ ok: boolean; store_name?: string | null }>(
        '/supabase-sync/test',
      );
      toast.success(data.store_name ? `${t.testSuccessToast}: ${data.store_name}` : t.testSuccessToast);
      await fetchStatus();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(msg || t.testErrorToast);
      await fetchStatus();
    } finally {
      setTesting(false);
    }
  };

  const handleSyncNow = async () => {
    if (!canManage) return;
    setSyncing(true);
    try {
      const { data } = await api.post<SupabaseSyncStatusResponse>('/supabase-sync/sync-now');
      applyStatus(data);
      toast.success(t.syncDoneToast);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(msg || t.testErrorToast);
      await fetchStatus();
    } finally {
      setSyncing(false);
    }
  };

  const handleBackfill = async () => {
    if (!canManage) return;
    setBackfilling(true);
    try {
      const { data } = await api.post<SupabaseSyncStatusResponse>('/supabase-sync/backfill');
      applyStatus(data);
      toast.success(t.backfillToast);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(msg || t.testErrorToast);
      await fetchStatus();
    } finally {
      setBackfilling(false);
    }
  };

  return (
    <div
      data-setting-section="supabase-cloud-sync"
      className="bg-card rounded-xl border border-border p-6 space-y-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-2.5">
          <Database size={20} className="text-brand mt-0.5 shrink-0" />
          <div>
            <h2 className="font-semibold text-foreground">{t.title}</h2>
            <p className="text-xs text-muted-foreground mt-1">{t.subtitle}</p>
          </div>
        </div>
        <Toggle
          value={enabled}
          label={t.enableToggle}
          disabled={!canManage || saving}
          dataTestId="supabase-sync-toggle"
          onChange={(val) => {
            setEnabled(val);
            if (status?.configured || (supabaseUrl.trim() && storeId.trim() && (syncToken.trim() || status?.has_token))) {
              void handleSave(val);
            }
          }}
        />
      </div>

      <p className="text-xs text-muted-foreground">{t.enableHint}</p>

      {loading ? (
        <div className="flex items-center justify-center py-6">
          <Loader2 size={20} className="animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-border bg-muted/40 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="flex items-center gap-2">
              {status?.enabled && !status.offline_mode ? (
                <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
              ) : (
                <CloudOff size={15} className="text-muted-foreground shrink-0" />
              )}
              <div>
                <p className="font-medium text-foreground">
                  {status?.offline_mode
                    ? t.statusPausedOffline
                    : status?.enabled
                      ? t.statusConnected
                      : t.statusDisabled}
                </p>
                <p className="text-muted-foreground">
                  {t.backfillLabel}: {status?.initial_backfill_done ? t.backfillDone : t.backfillPending}
                </p>
              </div>
            </div>

            <div>
              <p className="text-muted-foreground">{t.pendingLabel}</p>
              <p className="font-semibold text-foreground text-sm">{status?.pending_count ?? 0}</p>
            </div>

            <div>
              <p className="text-muted-foreground">{t.failedLabel}</p>
              <p className="font-semibold text-foreground text-sm">{status?.failed_count ?? 0}</p>
            </div>

            <div>
              <p className="text-muted-foreground">{t.lastSyncLabel}</p>
              <p className="font-medium text-foreground">
                {status?.last_sync_at ? formatDateTime(status.last_sync_at) : t.neverSynced}
              </p>
            </div>
          </div>

          {status?.last_error && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {status.last_error}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-foreground mb-1">
                {t.urlLabel}
              </label>
              <Ltr>
                <input
                  type="url"
                  disabled={!canManage}
                  value={supabaseUrl}
                  onChange={(e) => setSupabaseUrl(e.target.value)}
                  placeholder={t.urlPlaceholder}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-brand/40 disabled:opacity-60"
                />
              </Ltr>
            </div>

            <div>
              <label className="block text-xs font-medium text-foreground mb-1">
                {t.storeIdLabel}
              </label>
              <Ltr>
                <input
                  type="text"
                  disabled={!canManage}
                  value={storeId}
                  onChange={(e) => setStoreId(e.target.value)}
                  placeholder={t.storeIdPlaceholder}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-brand/40 disabled:opacity-60"
                />
              </Ltr>
            </div>

            <div>
              <label className="block text-xs font-medium text-foreground mb-1">
                {t.tokenLabel}
              </label>
              <Ltr>
                <input
                  type="password"
                  disabled={!canManage}
                  value={syncToken}
                  onChange={(e) => setSyncToken(e.target.value)}
                  placeholder={status?.has_token ? t.tokenSavedPlaceholder : t.tokenPlaceholder}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-brand/40 disabled:opacity-60"
                />
              </Ltr>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2">
            <Button
              type="button"
              disabled={!canManage || saving}
              onClick={() => void handleSave()}
              className="gap-1.5"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {t.saveBtn}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={!canManage || testing || !status?.configured}
              onClick={() => void handleTest()}
              className="gap-1.5"
            >
              {testing ? <Loader2 size={14} className="animate-spin" /> : <Wifi size={14} />}
              {t.testBtn}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={!canManage || syncing || !status?.configured || !status?.enabled}
              onClick={() => void handleSyncNow()}
              className="gap-1.5"
            >
              {syncing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              {t.syncNowBtn}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={!canManage || backfilling || !status?.configured}
              onClick={() => void handleBackfill()}
              className="gap-1.5"
            >
              {backfilling ? <Loader2 size={14} className="animate-spin" /> : <History size={14} />}
              {t.backfillBtn}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
