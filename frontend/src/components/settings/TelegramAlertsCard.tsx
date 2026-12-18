'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale } from 'use-intl';
import toast from 'react-hot-toast';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Loader2,
  RefreshCw,
  Save,
  Send,
  Wifi,
} from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Toggle } from '@/components/settings/Toggle';
import { Ltr } from '@/components/layout/Ltr';
import { useFormatDate } from '@/hooks/useFormatDate';

interface TelegramAlertsStatusResponse {
  enabled: boolean;
  configured: boolean;
  admin_chat_id: string;
  has_bot_token: boolean;
  token_unreadable: boolean;
  offline_mode: boolean;
  running: boolean;
  pending_count: number;
  failed_count: number;
  last_sent_at: string | null;
  last_error: string | null;
}

const LABELS = {
  ar: {
    title: 'إشعارات تيليجرام للإدارة',
    subtitle:
      'إرسال إشعار فوري للأدمن على تيليجرام عند إلغاء أي طلب جاري لم يكتمل (سواء بإلغاء الطلب أو إلغاء آخر صنف فيه)، مع حفظ التنبيهات محلياً وإرسالها تلقائياً عند عودة الإنترنت.',
    enableToggle: 'تفعيل إشعارات تيليجرام التلقائية',
    enableHint:
      'لا يتوقف الكاشير أبداً عند انقطاع الإنترنت؛ تُحفظ التنبيهات في طابور محلي وتُرسل تلقائياً فور توفر الاتصال.',
    statusActive: 'نشط',
    statusPausedOffline: 'متوقف (وضع عدم الاتصال مفعّل)',
    statusDisabled: 'معطّل',
    statusIncomplete: 'غير مكتمل الإعداد',
    pendingLabel: 'بانتظار الإرسال',
    failedLabel: 'محاولات متأخرة',
    lastSentLabel: 'آخر إشعار ناجح',
    neverSent: 'لم يُرسل بعد',
    tokenUnreadableWarning:
      'تعذر فك تشفير رمز البوت المحفوظ على هذا الجهاز. يرجى إعادة إدخال Bot Token وحفظ الإعدادات.',
    setupGuideTitle: 'خطوات الربط السريعة:',
    setupStep1: '1. أنشئ بوت من @BotFather على تيليجرام بالأمر /newbot وانسخ الـ Bot Token.',
    setupStep2:
      '2. أضف البوت في محادثة الأدمن (اضغط /start في الخاص أو أضف البوت لجروب الإدارة) ثم أدخل Chat ID.',
    botTokenLabel: 'رمز البوت (Bot Token)',
    botTokenSavedPlaceholder: '•••••••••••• (محفوظ — اتركه فارغاً للإبقاء على الرمز الحالي)',
    botTokenPlaceholder: '123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    chatIdLabel: 'معرّف محادثة الأدمن (Admin Chat ID)',
    chatIdPlaceholder: 'مثال: 123456789 أو -1001234567890',
    saveBtn: 'حفظ الإعدادات',
    testBtn: 'إرسال رسالة تجريبية',
    flushBtn: 'إرسال الطابور الآن',
    savedToast: 'تم حفظ إعدادات إشعارات تيليجرام',
    saveErrorToast: 'تعذر حفظ إعدادات تيليجرام',
    testSuccessToast: 'تم إرسال الرسالة التجريبية إلى تيليجرام بنجاح',
    testErrorToast: 'فشل إرسال الرسالة التجريبية إلى تيليجرام',
    flushSuccessToast: 'تم تحديث وإرسال طابور إشعارات تيليجرام',
    flushErrorToast: 'تعذر إرسال الإشعارات المعلقة حالياً',
  },
  en: {
    title: 'Telegram Admin Alerts',
    subtitle:
      'Sends an instant Telegram message to the Admin whenever an ongoing uncompleted order is cancelled (directly or via its last active item), queuing locally while offline.',
    enableToggle: 'Enable automatic Telegram alerts',
    enableHint:
      'POS stays 100% offline-first; alerts queue locally during outages and deliver automatically when connectivity returns.',
    statusActive: 'Active',
    statusPausedOffline: 'Paused (Offline Mode is On)',
    statusDisabled: 'Disabled',
    statusIncomplete: 'Not Configured',
    pendingLabel: 'Pending Queue',
    failedLabel: 'Retrying',
    lastSentLabel: 'Last Sent',
    neverSent: 'Not sent yet',
    tokenUnreadableWarning:
      'Saved Bot Token could not be decrypted on this device. Please re-enter the Bot Token and save.',
    setupGuideTitle: 'Quick Setup:',
    setupStep1: '1. Create a bot via @BotFather (/newbot) and copy its Bot Token.',
    setupStep2:
      '2. Press /start in the bot chat (or add the bot to your admin group) and enter the Admin Chat ID.',
    botTokenLabel: 'Bot Token',
    botTokenSavedPlaceholder: '•••••••••••• (saved — leave blank to keep current token)',
    botTokenPlaceholder: '123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    chatIdLabel: 'Admin Chat ID',
    chatIdPlaceholder: 'e.g. 123456789 or -1001234567890',
    saveBtn: 'Save Settings',
    testBtn: 'Send Test Message',
    flushBtn: 'Flush Queue Now',
    savedToast: 'Telegram alert settings saved',
    saveErrorToast: 'Failed to save Telegram settings',
    testSuccessToast: 'Test message sent to Telegram',
    testErrorToast: 'Failed to send test message to Telegram',
    flushSuccessToast: 'Telegram alert queue flushed',
    flushErrorToast: 'Failed to flush Telegram alert queue',
  },
} as const;

export function TelegramAlertsCard({ canManage }: { canManage: boolean }) {
  const locale = useLocale();
  const t = locale.startsWith('ar') ? LABELS.ar : LABELS.en;
  const { formatDateTime } = useFormatDate();

  const [status, setStatus] = useState<TelegramAlertsStatusResponse | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [botToken, setBotToken] = useState('');
  const [adminChatId, setAdminChatId] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [flushing, setFlushing] = useState(false);

  const applyStatus = useCallback((data: TelegramAlertsStatusResponse, resetTokenField = false) => {
    setStatus(data);
    setEnabled(Boolean(data.enabled));
    setAdminChatId(data.admin_chat_id || '');
    if (resetTokenField) setBotToken('');
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const { data } = await api.get<TelegramAlertsStatusResponse>('/telegram/status');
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
      .get<TelegramAlertsStatusResponse>('/telegram/status')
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
      const { data } = await api.put<TelegramAlertsStatusResponse>('/telegram/config', {
        enabled: nextEnabledOverride ?? enabled,
        admin_chat_id: adminChatId.trim(),
        ...(botToken.trim() ? { bot_token: botToken.trim() } : {}),
      });
      applyStatus(data, true);
      toast.success(t.savedToast);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(msg || t.saveErrorToast);
      if (nextEnabledOverride !== undefined && status) {
        setEnabled(Boolean(status.enabled));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!canManage) return;
    setTesting(true);
    try {
      await api.post('/telegram/test');
      toast.success(t.testSuccessToast);
      await fetchStatus();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(msg || t.testErrorToast);
      await fetchStatus();
    } finally {
      setTesting(false);
    }
  };

  const handleFlushNow = async () => {
    if (!canManage) return;
    setFlushing(true);
    try {
      const { data } = await api.post<TelegramAlertsStatusResponse>('/telegram/flush');
      applyStatus(data);
      toast.success(t.flushSuccessToast);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(msg || t.flushErrorToast);
      await fetchStatus();
    } finally {
      setFlushing(false);
    }
  };

  const queuedCount = (status?.pending_count ?? 0) + (status?.failed_count ?? 0);

  return (
    <div
      data-setting-section="telegram-alerts"
      className="bg-card rounded-xl border border-border p-6 space-y-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-2.5">
          <Send size={20} className="text-brand mt-0.5 shrink-0" />
          <div>
            <h2 className="font-semibold text-foreground">{t.title}</h2>
            <p className="text-xs text-muted-foreground mt-1">{t.subtitle}</p>
          </div>
        </div>
        <Toggle
          value={enabled}
          label={t.enableToggle}
          disabled={!canManage || saving}
          dataTestId="telegram-alerts-toggle"
          onChange={(val) => {
            setEnabled(val);
            if (
              status?.configured ||
              (adminChatId.trim() && (botToken.trim() || status?.has_bot_token))
            ) {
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
              {status?.enabled && status.configured && !status.offline_mode ? (
                <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
              ) : (
                <CloudOff size={15} className="text-muted-foreground shrink-0" />
              )}
              <div>
                <p className="font-medium text-foreground">
                  {status?.offline_mode
                    ? t.statusPausedOffline
                    : !status?.configured
                      ? t.statusIncomplete
                      : status.enabled
                        ? t.statusActive
                        : t.statusDisabled}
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
              <p className="text-muted-foreground">{t.lastSentLabel}</p>
              <p className="font-medium text-foreground">
                {status?.last_sent_at ? formatDateTime(status.last_sent_at) : t.neverSent}
              </p>
            </div>
          </div>

          {status?.token_unreadable && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <span>{t.tokenUnreadableWarning}</span>
            </div>
          )}

          {status?.last_error && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {status.last_error}
            </div>
          )}

          <div className="rounded-lg border border-border bg-muted/30 p-3.5 text-xs text-muted-foreground space-y-1">
            <p className="font-medium text-foreground">{t.setupGuideTitle}</p>
            <p>{t.setupStep1}</p>
            <p>{t.setupStep2}</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-foreground mb-1">
                {t.botTokenLabel}
              </label>
              <Ltr>
                <input
                  type="password"
                  disabled={!canManage}
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder={
                    status?.has_bot_token ? t.botTokenSavedPlaceholder : t.botTokenPlaceholder
                  }
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-brand/40 disabled:opacity-60"
                />
              </Ltr>
            </div>

            <div>
              <label className="block text-xs font-medium text-foreground mb-1">
                {t.chatIdLabel}
              </label>
              <Ltr>
                <input
                  type="text"
                  disabled={!canManage}
                  value={adminChatId}
                  onChange={(e) => setAdminChatId(e.target.value)}
                  placeholder={t.chatIdPlaceholder}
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
              disabled={!canManage || testing || !status?.configured || status?.offline_mode}
              onClick={() => void handleTest()}
              className="gap-1.5"
            >
              {testing ? <Loader2 size={14} className="animate-spin" /> : <Wifi size={14} />}
              {t.testBtn}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={
                !canManage ||
                flushing ||
                !status?.configured ||
                !status?.enabled ||
                status?.offline_mode ||
                queuedCount === 0
              }
              onClick={() => void handleFlushNow()}
              className="gap-1.5"
            >
              {flushing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              {t.flushBtn}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
