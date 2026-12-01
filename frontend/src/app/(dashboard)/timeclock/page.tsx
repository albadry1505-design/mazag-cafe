'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  CheckCircle2,
  Clock,
  Delete,
  Download,
  Edit,
  KeyRound,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Timer,
  Trash2,
  Users,
  Wallet,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useLocale, useTranslations, type AppConfig } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import CurrencyAmountInput from '@/components/ui/CurrencyAmountInput';
import { Ltr } from '@/components/layout/Ltr';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { ROLE_LABEL_KEYS } from '@/lib/i18n-enums';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useAmountFormat } from '@/hooks/useAmountFormat';
import { useFormatDate } from '@/hooks/useFormatDate';
import { formatInstantForDateTimeInput } from '@shared/scheduled-time';
import type {
  AttendanceLogRecord,
  AttendanceSummary,
  PayrollPaymentRecord,
  PayrollResponse,
  PayrollStaffSummary,
  TimeclockContext,
  TimeclockStaffItem,
} from '@/lib/types';

type StaffKey = keyof AppConfig['Messages']['staff'];

function extractApiError(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const msg = error.response?.data?.error;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

function monthStartFor(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

function formatDurationHm(
  minutes: number | null | undefined,
  t: (key: 'durationFormat', values: { hours: number; minutes: number }) => string,
): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const rem = safe % 60;
  return t('durationFormat', { hours, minutes: rem });
}

export default function TimeclockPage() {
  const t = useTranslations('timeclock');
  const tStaff = useTranslations('staff');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const { currentTenant } = useAuthStore();
  const fmtCurrency = useFormatCurrency();
  const amountFormat = useAmountFormat();
  const { formatDate, formatTime, formatDateTime } = useFormatDate();

  const canUseTimeclock = tenantCan(currentTenant, 'staff.timeclock.use');
  const canViewPayroll = tenantCan(currentTenant, 'staff.payroll.view');
  const canManagePayroll = tenantCan(currentTenant, 'staff.payroll.manage');

  const roleLabel = useCallback(
    (role: string) => {
      const key = ROLE_LABEL_KEYS[role] as StaffKey | undefined;
      return key ? tStaff(key) : role;
    },
    [tStaff],
  );

  const defaultTab = canUseTimeclock ? 'kiosk' : 'payroll';
  const [activeTab, setActiveTab] = useState<'kiosk' | 'logs' | 'payroll'>(defaultTab);
  const [context, setContext] = useState<TimeclockContext | null>(null);
  const [clockNow, setClockNow] = useState<Date>(() => new Date());

  // Kiosk state
  const [kioskStaff, setKioskStaff] = useState<TimeclockStaffItem[]>([]);
  const [selectedStaffId, setSelectedStaffId] = useState<string>('');
  const [pin, setPin] = useState('');
  const [punchNote, setPunchNote] = useState('');
  const [punchLoading, setPunchLoading] = useState(false);
  const [punchError, setPunchError] = useState<string | null>(null);
  const [lastPunchBanner, setLastPunchBanner] = useState<{
    action: 'clock_in' | 'clock_out';
    message: string;
    isLate?: boolean;
  } | null>(null);

  // Logs state
  const [logFrom, setLogFrom] = useState('');
  const [logTo, setLogTo] = useState('');
  const [logStaffId, setLogStaffId] = useState('');
  const [logStatus, setLogStatus] = useState<'all' | 'open' | 'closed' | 'voided'>('all');
  const [logLateOnly, setLogLateOnly] = useState(false);
  const [logs, setLogs] = useState<AttendanceLogRecord[]>([]);
  const [logsSummary, setLogsSummary] = useState<AttendanceSummary | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);

  // Payroll state
  const [payFrom, setPayFrom] = useState('');
  const [payTo, setPayTo] = useState('');
  const [payStaffId, setPayStaffId] = useState('');
  const [payroll, setPayroll] = useState<PayrollResponse | null>(null);
  const [payments, setPayments] = useState<PayrollPaymentRecord[]>([]);
  const [payrollLoading, setPayrollLoading] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Manual / Edit Attendance modal
  const [logDialogOpen, setLogDialogOpen] = useState(false);
  const [editingLog, setEditingLog] = useState<AttendanceLogRecord | null>(null);
  const [logFormUserId, setLogFormUserId] = useState('');
  const [logFormClockIn, setLogFormClockIn] = useState('');
  const [logFormClockOut, setLogFormClockOut] = useState('');
  const [logFormNotes, setLogFormNotes] = useState('');
  const [savingLog, setSavingLog] = useState(false);

  // Void Log modal
  const [voidLogTarget, setVoidLogTarget] = useState<AttendanceLogRecord | null>(null);
  const [voidLogReason, setVoidLogReason] = useState('');
  const [voidingLog, setVoidingLog] = useState(false);

  // Edit Rate / Shift Schedule modal
  const [compTarget, setCompTarget] = useState<PayrollStaffSummary | null>(null);
  const [compHourlyRate, setCompHourlyRate] = useState<number | ''>(0);
  const [compShiftStart, setCompShiftStart] = useState('');
  const [compShiftEnd, setCompShiftEnd] = useState('');
  const [compGraceMinutes, setCompGraceMinutes] = useState('0');
  const [savingComp, setSavingComp] = useState(false);

  // Record Payout modal
  const [payoutTarget, setPayoutTarget] = useState<PayrollStaffSummary | null>(null);
  const [payoutBasePay, setPayoutBasePay] = useState<number | ''>(0);
  const [payoutBonus, setPayoutBonus] = useState<number | ''>(0);
  const [payoutDeduction, setPayoutDeduction] = useState<number | ''>(0);
  const [payoutMethod, setPayoutMethod] = useState<'cash' | 'bank_transfer' | 'other'>('cash');
  const [payoutNotes, setPayoutNotes] = useState('');
  const [savingPayout, setSavingPayout] = useState(false);

  // Void Payout modal
  const [voidPayoutTarget, setVoidPayoutTarget] = useState<PayrollPaymentRecord | null>(null);
  const [voidPayoutReason, setVoidPayoutReason] = useState('');
  const [voidingPayout, setVoidingPayout] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setClockNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let active = true;
    api
      .get('/timeclock/context')
      .then(({ data }) => {
        if (!active) return;
        const ctx = data as TimeclockContext;
        setContext(ctx);
        const start = monthStartFor(ctx.business_date);
        setLogFrom((prev) => prev || start);
        setLogTo((prev) => prev || ctx.business_date);
        setPayFrom((prev) => prev || start);
        setPayTo((prev) => prev || ctx.business_date);
      })
      .catch((error) => {
        if (active) toast.error(extractApiError(error, t('failedToLoad')));
      });
    if (canUseTimeclock) {
      api
        .get('/timeclock/staff')
        .then(({ data }) => {
          if (!active) return;
          const list = (data?.staff ?? []) as TimeclockStaffItem[];
          setKioskStaff(list);
          setSelectedStaffId((current) => {
            if (current && list.some((item) => item.id === current)) return current;
            return list.find((item) => item.has_pin)?.id ?? list[0]?.id ?? '';
          });
        })
        .catch((error) => {
          if (active) toast.error(extractApiError(error, t('failedToLoad')));
        });
    }
    return () => {
      active = false;
    };
  }, [canUseTimeclock, t]);

  const loadKiosk = useCallback(async () => {
    if (!canUseTimeclock) return;
    try {
      const { data } = await api.get('/timeclock/staff');
      const list = (data?.staff ?? []) as TimeclockStaffItem[];
      setKioskStaff(list);
      setSelectedStaffId((current) => {
        if (current && list.some((item) => item.id === current)) return current;
        return list.find((item) => item.has_pin)?.id ?? list[0]?.id ?? '';
      });
    } catch (error) {
      toast.error(extractApiError(error, t('failedToLoad')));
    }
  }, [canUseTimeclock, t]);

  const loadLogs = useCallback(async () => {
    if (!canViewPayroll || !logFrom || !logTo) return;
    setLogsLoading(true);
    try {
      const { data } = await api.get('/timeclock/logs', {
        params: {
          from: logFrom,
          to: logTo,
          ...(logStaffId ? { user_id: logStaffId } : {}),
          status: logStatus,
          ...(logLateOnly ? { late_only: true } : {}),
        },
      });
      setLogs(data?.logs ?? []);
      setLogsSummary(data?.summary ?? null);
    } catch (error) {
      toast.error(extractApiError(error, t('failedToLoad')));
    } finally {
      setLogsLoading(false);
    }
  }, [canViewPayroll, logFrom, logTo, logStaffId, logStatus, logLateOnly, t]);

  const loadPayroll = useCallback(async () => {
    if (!canViewPayroll || !payFrom || !payTo) return;
    setPayrollLoading(true);
    try {
      const params = {
        from: payFrom,
        to: payTo,
        ...(payStaffId ? { user_id: payStaffId } : {}),
      };
      const [summaryRes, paymentsRes] = await Promise.all([
        api.get('/timeclock/payroll', { params }),
        api.get('/timeclock/payroll/payments', { params }),
      ]);
      setPayroll(summaryRes.data as PayrollResponse);
      setPayments((paymentsRes.data?.payments ?? []) as PayrollPaymentRecord[]);
    } catch (error) {
      toast.error(extractApiError(error, t('failedToLoad')));
    } finally {
      setPayrollLoading(false);
    }
  }, [canViewPayroll, payFrom, payTo, payStaffId, t]);

  useEffect(() => {
    if ((activeTab !== 'logs' && activeTab !== 'payroll') || !canViewPayroll || !logFrom || !logTo) {
      return;
    }
    let active = true;
    api
      .get('/timeclock/logs', {
        params: {
          from: logFrom,
          to: logTo,
          ...(logStaffId ? { user_id: logStaffId } : {}),
          status: logStatus,
          ...(logLateOnly ? { late_only: true } : {}),
        },
      })
      .then(({ data }) => {
        if (!active) return;
        setLogs(data?.logs ?? []);
        setLogsSummary(data?.summary ?? null);
      })
      .catch((error) => {
        if (active) toast.error(extractApiError(error, t('failedToLoad')));
      });
    return () => {
      active = false;
    };
  }, [activeTab, canViewPayroll, logFrom, logTo, logStaffId, logStatus, logLateOnly, t]);

  useEffect(() => {
    if ((activeTab !== 'logs' && activeTab !== 'payroll') || !canViewPayroll || !payFrom || !payTo) {
      return;
    }
    let active = true;
    const params = {
      from: payFrom,
      to: payTo,
      ...(payStaffId ? { user_id: payStaffId } : {}),
    };
    Promise.all([
      api.get('/timeclock/payroll', { params }),
      api.get('/timeclock/payroll/payments', { params }),
    ])
      .then(([summaryRes, paymentsRes]) => {
        if (!active) return;
        setPayroll(summaryRes.data as PayrollResponse);
        setPayments((paymentsRes.data?.payments ?? []) as PayrollPaymentRecord[]);
      })
      .catch((error) => {
        if (active) toast.error(extractApiError(error, t('failedToLoad')));
      });
    return () => {
      active = false;
    };
  }, [activeTab, canViewPayroll, payFrom, payTo, payStaffId, t]);

  const selectedStaff = useMemo(
    () => kioskStaff.find((item) => item.id === selectedStaffId) ?? null,
    [kioskStaff, selectedStaffId],
  );

  const kioskCounts = useMemo(() => {
    let onShift = 0;
    let offShift = 0;
    let noPin = 0;
    for (const member of kioskStaff) {
      if (member.active_shift) onShift += 1;
      else offShift += 1;
      if (!member.has_pin) noPin += 1;
    }
    return { onShift, offShift, noPin };
  }, [kioskStaff]);

  const storeTimezone = context?.timezone || currentTenant?.timezone || 'UTC';
  const liveClockDisplay = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(locale || undefined, {
        timeZone: storeTimezone,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(clockNow);
    } catch {
      return clockNow.toLocaleTimeString();
    }
  }, [clockNow, locale, storeTimezone]);

  const handleDigitPress = (digit: string) => {
    setPunchError(null);
    setPin((prev) => (prev.length >= 6 ? prev : `${prev}${digit}`));
  };

  const handlePinBackspace = () => {
    setPunchError(null);
    setPin((prev) => prev.slice(0, -1));
  };

  const handlePunchSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedStaff || !selectedStaff.has_pin || pin.length < 4 || punchLoading) return;
    setPunchLoading(true);
    setPunchError(null);
    try {
      const { data } = await api.post('/timeclock/punch', {
        user_id: selectedStaff.id,
        pin,
        notes: punchNote.trim() || undefined,
      });
      const action = data.action as 'clock_in' | 'clock_out';
      const entry = data.entry as AttendanceLogRecord;
      setPin('');
      setPunchNote('');

      if (action === 'clock_in') {
        const timeStr = formatTime(entry.clock_in_at);
        const msg =
          entry.late_minutes > 0
            ? t('clockInLateToast', { name: selectedStaff.name, minutes: entry.late_minutes })
            : t('clockInSuccessToast', { name: selectedStaff.name, time: timeStr });
        toast.success(msg);
        setLastPunchBanner({ action, message: msg, isLate: entry.late_minutes > 0 });
      } else {
        const duration = formatDurationHm(entry.worked_minutes, t);
        const msg = t('clockOutSuccessToast', { name: selectedStaff.name, duration });
        toast.success(msg);
        setLastPunchBanner({ action, message: msg });
      }

      await loadKiosk();
      if (canViewPayroll) {
        void loadLogs();
        void loadPayroll();
      }
    } catch (error) {
      const msg = extractApiError(error, t('failedPunch'));
      setPunchError(msg);
      toast.error(msg);
    } finally {
      setPunchLoading(false);
    }
  };

  const openManualLogModal = () => {
    const defaultUser = logStaffId || payroll?.staff[0]?.user_id || kioskStaff[0]?.id || '';
    setEditingLog(null);
    setLogFormUserId(defaultUser);
    setLogFormClockIn(formatInstantForDateTimeInput(new Date(), storeTimezone));
    setLogFormClockOut('');
    setLogFormNotes('');
    setLogDialogOpen(true);
  };

  const openEditLogModal = (entry: AttendanceLogRecord) => {
    setEditingLog(entry);
    setLogFormUserId(entry.user_id);
    setLogFormClockIn(formatInstantForDateTimeInput(entry.clock_in_at, storeTimezone));
    setLogFormClockOut(
      entry.clock_out_at ? formatInstantForDateTimeInput(entry.clock_out_at, storeTimezone) : '',
    );
    setLogFormNotes(entry.notes || '');
    setLogDialogOpen(true);
  };

  const handleSaveLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!logFormClockIn) return;
    setSavingLog(true);
    try {
      if (editingLog) {
        await api.put(`/timeclock/logs/${editingLog.id}`, {
          local_clock_in: logFormClockIn,
          local_clock_out: logFormClockOut ? logFormClockOut : null,
          notes: logFormNotes,
        });
      } else {
        await api.post('/timeclock/logs/manual', {
          user_id: logFormUserId,
          local_clock_in: logFormClockIn,
          ...(logFormClockOut ? { local_clock_out: logFormClockOut } : {}),
          notes: logFormNotes,
        });
      }
      toast.success(t('logSavedToast'));
      setLogDialogOpen(false);
      await Promise.all([loadKiosk(), loadLogs(), loadPayroll()]);
    } catch (error) {
      toast.error(extractApiError(error, t('failedSaveLog')));
    } finally {
      setSavingLog(false);
    }
  };

  const handleForceClockOut = async (entry: AttendanceLogRecord) => {
    try {
      await api.put(`/timeclock/logs/${entry.id}`, {
        clock_out_at: new Date().toISOString(),
      });
      toast.success(t('logSavedToast'));
      await Promise.all([loadKiosk(), loadLogs(), loadPayroll()]);
    } catch (error) {
      toast.error(extractApiError(error, t('failedSaveLog')));
    }
  };

  const handleConfirmVoidLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidLogTarget || !voidLogReason.trim()) return;
    setVoidingLog(true);
    try {
      await api.post(`/timeclock/logs/${voidLogTarget.id}/void`, {
        reason: voidLogReason.trim(),
      });
      toast.success(t('logVoidedToast'));
      setVoidLogTarget(null);
      setVoidLogReason('');
      await Promise.all([loadKiosk(), loadLogs(), loadPayroll()]);
    } catch (error) {
      toast.error(extractApiError(error, t('failedVoidLog')));
    } finally {
      setVoidingLog(false);
    }
  };

  const openCompensationModal = (member: PayrollStaffSummary) => {
    setCompTarget(member);
    setCompHourlyRate(member.hourly_rate);
    setCompShiftStart(member.shift_start_time || '');
    setCompShiftEnd(member.shift_end_time || '');
    setCompGraceMinutes(String(member.late_grace_minutes ?? 0));
  };

  const handleSaveCompensation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compTarget) return;
    setSavingComp(true);
    try {
      await api.patch(`/staff/${compTarget.user_id}/compensation`, {
        hourly_rate: compHourlyRate === '' ? 0 : compHourlyRate,
        shift_start_time: compShiftStart.trim() || null,
        shift_end_time: compShiftEnd.trim() || null,
        late_grace_minutes: compGraceMinutes.trim() === '' ? 0 : Number(compGraceMinutes),
      });
      toast.success(t('compensationSavedToast'));
      setCompTarget(null);
      await Promise.all([loadKiosk(), loadPayroll()]);
    } catch (error) {
      toast.error(extractApiError(error, t('failedSaveCompensation')));
    } finally {
      setSavingComp(false);
    }
  };

  const openPayoutModal = (member: PayrollStaffSummary) => {
    setPayoutTarget(member);
    setPayoutBasePay(member.remaining_due);
    setPayoutBonus(0);
    setPayoutDeduction(0);
    setPayoutMethod('cash');
    setPayoutNotes('');
  };

  const computedNetPayout = useMemo(() => {
    const base = typeof payoutBasePay === 'number' ? payoutBasePay : 0;
    const bonus = typeof payoutBonus === 'number' ? payoutBonus : 0;
    const deduction = typeof payoutDeduction === 'number' ? payoutDeduction : 0;
    return base + bonus - deduction;
  }, [payoutBasePay, payoutBonus, payoutDeduction]);

  const handleCreatePayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutTarget || !payFrom || !payTo) return;
    setSavingPayout(true);
    try {
      await api.post('/timeclock/payroll/payments', {
        user_id: payoutTarget.user_id,
        period_start: payFrom,
        period_end: payTo,
        base_pay: typeof payoutBasePay === 'number' ? payoutBasePay : 0,
        bonus_amount: typeof payoutBonus === 'number' ? payoutBonus : 0,
        deduction_amount: typeof payoutDeduction === 'number' ? payoutDeduction : 0,
        payment_method: payoutMethod,
        notes: payoutNotes.trim() || undefined,
      });
      toast.success(t('payoutSavedToast'));
      setPayoutTarget(null);
      await loadPayroll();
    } catch (error) {
      toast.error(extractApiError(error, t('failedRecordPayout')));
    } finally {
      setSavingPayout(false);
    }
  };

  const handleConfirmVoidPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidPayoutTarget || !voidPayoutReason.trim()) return;
    setVoidingPayout(true);
    try {
      await api.post(`/timeclock/payroll/payments/${voidPayoutTarget.id}/void`, {
        reason: voidPayoutReason.trim(),
      });
      toast.success(t('payoutVoidedToast'));
      setVoidPayoutTarget(null);
      setVoidPayoutReason('');
      await loadPayroll();
    } catch (error) {
      toast.error(extractApiError(error, t('failedVoidPayout')));
    } finally {
      setVoidingPayout(false);
    }
  };

  const handleExportCsv = async () => {
    if (!payFrom || !payTo || exportingCsv) return;
    setExportingCsv(true);
    try {
      const response = await api.get('/timeclock/payroll/export', {
        params: {
          from: payFrom,
          to: payTo,
          ...(payStaffId ? { user_id: payStaffId } : {}),
        },
        responseType: 'blob',
      });
      const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `staff-payroll-${payFrom}-to-${payTo}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(extractApiError(error, t('exportFailed')));
    } finally {
      setExportingCsv(false);
    }
  };

  const staffOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of kioskStaff) map.set(s.id, s.name);
    for (const s of payroll?.staff ?? []) map.set(s.user_id, s.staff_name);
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [kioskStaff, payroll]);

  const paymentMethodLabel = (method: PayrollPaymentRecord['payment_method']) => {
    switch (method) {
      case 'cash':
        return t('methodCash');
      case 'bank_transfer':
        return t('methodBankTransfer');
      case 'other':
        return t('methodOther');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground mt-0.5">{t('subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {context?.business_date && (
            <Badge variant="outline" className="gap-1.5 px-3 py-1 text-xs font-medium">
              <CalendarClock size={14} />
              <span>{t('storeDateLabel', { date: context.business_date })}</span>
            </Badge>
          )}
          <Badge variant="secondary" className="gap-1.5 px-3 py-1 text-sm font-mono">
            <Clock size={14} />
            <Ltr>{liveClockDisplay}</Ltr>
          </Badge>
        </div>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as 'kiosk' | 'logs' | 'payroll')}
        className="space-y-4"
      >
        <TabsList>
          {canUseTimeclock && (
            <TabsTrigger value="kiosk" className="gap-1.5">
              <KeyRound size={15} />
              <span>{t('tabKiosk')}</span>
            </TabsTrigger>
          )}
          {canViewPayroll && (
            <TabsTrigger value="logs" className="gap-1.5">
              <Timer size={15} />
              <span>{t('tabLogs')}</span>
            </TabsTrigger>
          )}
          {canViewPayroll && (
            <TabsTrigger value="payroll" className="gap-1.5">
              <Wallet size={15} />
              <span>{t('tabPayroll')}</span>
            </TabsTrigger>
          )}
        </TabsList>

        {canUseTimeclock && (
          <TabsContent value="kiosk" className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Card>
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground">{t('onShiftNow')}</p>
                    <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                      {kioskCounts.onShift}
                    </p>
                  </div>
                  <CheckCircle2 className="text-emerald-600 dark:text-emerald-400" size={24} />
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground">{t('offShift')}</p>
                    <p className="text-2xl font-bold text-foreground">{kioskCounts.offShift}</p>
                  </div>
                  <Users className="text-muted-foreground" size={24} />
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground">{t('pinNotSetCount')}</p>
                    <p className="text-2xl font-bold text-amber-600 dark:text-amber-400">
                      {kioskCounts.noPin}
                    </p>
                  </div>
                  <KeyRound className="text-amber-600 dark:text-amber-400" size={24} />
                </CardContent>
              </Card>
            </div>

            {lastPunchBanner && (
              <div
                className={`rounded-xl border px-4 py-3 flex items-center justify-between gap-3 ${
                  lastPunchBanner.isLate
                    ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                }`}
              >
                <div className="flex items-center gap-2 text-sm font-medium">
                  <CheckCircle2 size={18} />
                  <span>{lastPunchBanner.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setLastPunchBanner(null)}
                  className="text-xs underline opacity-75 hover:opacity-100"
                >
                  {tCommon('close')}
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
                {kioskStaff.map((member) => {
                  const isSelected = selectedStaffId === member.id;
                  const isActiveShift = Boolean(member.active_shift);
                  return (
                    <button
                      key={member.id}
                      type="button"
                      onClick={() => {
                        setSelectedStaffId(member.id);
                        setPin('');
                        setPunchError(null);
                      }}
                      className={`text-start rounded-xl border p-4 transition-all ${
                        isSelected
                          ? 'border-brand ring-2 ring-brand/30 bg-card shadow-sm'
                          : 'border-border bg-card hover:border-brand/50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground truncate">{member.name}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {roleLabel(member.role)}
                            {member.shift_start_time && member.shift_end_time ? (
                              <span className="ms-2">
                                · <Ltr>{`${member.shift_start_time}–${member.shift_end_time}`}</Ltr>
                              </span>
                            ) : null}
                          </p>
                        </div>
                        {isActiveShift ? (
                          <Badge className="bg-emerald-600 text-white shrink-0">
                            {t('statusOpen')}
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="shrink-0">
                            {t('offShift')}
                          </Badge>
                        )}
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                        {member.active_shift ? (
                          <>
                            <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                              {t('clockedInSince', {
                                time: formatTime(member.active_shift.clock_in_at),
                              })}
                            </span>
                            {member.active_shift.late_minutes > 0 && (
                              <Badge
                                variant="outline"
                                className="border-amber-400 text-amber-700 dark:text-amber-300"
                              >
                                {t('lateBadge', { minutes: member.active_shift.late_minutes })}
                              </Badge>
                            )}
                          </>
                        ) : !member.has_pin ? (
                          <span className="text-amber-600 dark:text-amber-400">
                            {t('noPinNotice')}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{t('enterPinPrompt')}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <Card className="lg:col-span-5">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center justify-between gap-2">
                    <span>{selectedStaff ? selectedStaff.name : t('selectStaffPrompt')}</span>
                    {selectedStaff && (
                      <Badge variant="outline">{roleLabel(selectedStaff.role)}</Badge>
                    )}
                  </CardTitle>
                  {selectedStaff?.active_shift && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      {t('clockedInSince', {
                        time: formatDateTime(selectedStaff.active_shift.clock_in_at),
                      })}
                    </p>
                  )}
                </CardHeader>
                <CardContent>
                  <form onSubmit={handlePunchSubmit} className="space-y-4">
                    <div>
                      <input
                        type="password"
                        value={pin}
                        onChange={(e) => {
                          setPunchError(null);
                          setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                        }}
                        placeholder={t('enterPinPrompt')}
                        maxLength={6}
                        inputMode="numeric"
                        dir="ltr"
                        disabled={!selectedStaff || !selectedStaff.has_pin || punchLoading}
                        className="w-full px-4 py-3 text-center text-2xl font-mono tracking-[0.5em] rounded-xl border border-border bg-background text-foreground outline-none focus:ring-2 focus:ring-brand"
                      />
                      {punchError && (
                        <p className="text-xs text-red-600 dark:text-red-400 mt-1.5">
                          {punchError}
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2" dir="ltr">
                      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                        <Button
                          key={digit}
                          type="button"
                          variant="outline"
                          className="h-12 text-lg font-semibold"
                          disabled={!selectedStaff || !selectedStaff.has_pin || punchLoading}
                          onClick={() => handleDigitPress(digit)}
                        >
                          {digit}
                        </Button>
                      ))}
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-12 text-xs"
                        disabled={!selectedStaff || !selectedStaff.has_pin || punchLoading}
                        onClick={() => {
                          setPin('');
                          setPunchError(null);
                        }}
                      >
                        {t('clearPin')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-12 text-lg font-semibold"
                        disabled={!selectedStaff || !selectedStaff.has_pin || punchLoading}
                        onClick={() => handleDigitPress('0')}
                      >
                        0
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-12"
                        aria-label={t('backspace')}
                        disabled={!selectedStaff || !selectedStaff.has_pin || punchLoading}
                        onClick={handlePinBackspace}
                      >
                        <Delete size={18} />
                      </Button>
                    </div>

                    <input
                      type="text"
                      value={punchNote}
                      onChange={(e) => setPunchNote(e.target.value)}
                      placeholder={t('noteOptionalPlaceholder')}
                      maxLength={500}
                      disabled={!selectedStaff || !selectedStaff.has_pin || punchLoading}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background text-foreground outline-none focus:ring-2 focus:ring-brand"
                    />

                    <Button
                      type="submit"
                      disabled={
                        !selectedStaff || !selectedStaff.has_pin || pin.length < 4 || punchLoading
                      }
                      className={`w-full h-12 text-base font-semibold gap-2 ${
                        selectedStaff?.active_shift
                          ? 'bg-amber-600 hover:bg-amber-700 text-white'
                          : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      }`}
                    >
                      {selectedStaff?.active_shift ? (
                        <>
                          <LogOut size={18} />
                          <span>{t('clockOutButton')}</span>
                        </>
                      ) : (
                        <>
                          <LogIn size={18} />
                          <span>{t('clockInButton')}</span>
                        </>
                      )}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            </div>
          </TabsContent>
        )}

        {canViewPayroll && (
          <TabsContent value="logs" className="space-y-4">
            <Card>
              <CardContent className="p-4 flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t('filterFrom')}
                  </label>
                  <DatePickerInput
                    type="date"
                    value={logFrom}
                    onChange={(e) => setLogFrom(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t('filterTo')}
                  </label>
                  <DatePickerInput
                    type="date"
                    value={logTo}
                    onChange={(e) => setLogTo(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t('filterStaff')}
                  </label>
                  <select
                    value={logStaffId}
                    onChange={(e) => setLogStaffId(e.target.value)}
                    className="h-9 rounded-lg border border-border bg-card px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="">{t('allStaff')}</option>
                    {staffOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t('filterStatus')}
                  </label>
                  <select
                    value={logStatus}
                    onChange={(e) =>
                      setLogStatus(e.target.value as 'all' | 'open' | 'closed' | 'voided')
                    }
                    className="h-9 rounded-lg border border-border bg-card px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="all">{t('statusAll')}</option>
                    <option value="open">{t('statusOpen')}</option>
                    <option value="closed">{t('statusClosed')}</option>
                    <option value="voided">{t('statusVoided')}</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 h-9 px-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={logLateOnly}
                    onChange={(e) => setLogLateOnly(e.target.checked)}
                    className="rounded border-border text-brand focus:ring-brand"
                  />
                  <span>{t('lateOnlyFilter')}</span>
                </label>
                <div className="ms-auto flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void loadLogs()}
                    disabled={logsLoading}
                  >
                    <RefreshCw size={14} className="me-1" />
                    {t('refresh')}
                  </Button>
                  {canManagePayroll && (
                    <Button type="button" size="sm" onClick={openManualLogModal}>
                      <Plus size={14} className="me-1" />
                      {t('manualEntryButton')}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>

            {logsSummary && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('totalShifts')}</p>
                    <p className="text-2xl font-bold mt-1">{logsSummary.total_shifts}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('activeShifts')}</p>
                    <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                      {logsSummary.open_shifts}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('totalWorkedHours')}</p>
                    <p className="text-2xl font-bold mt-1">
                      <Ltr>{formatDurationHm(logsSummary.total_worked_minutes, t)}</Ltr>
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('totalLateMinutes')}</p>
                    <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">
                      <Ltr>{t('minutesUnit', { minutes: logsSummary.total_late_minutes })}</Ltr>
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {t('lateShiftsSub', { count: logsSummary.late_shifts })}
                    </p>
                  </CardContent>
                </Card>
              </div>
            )}

            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="text-start px-4 py-3 font-medium">{t('colStaff')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colDate')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colSchedule')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colClockIn')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colClockOut')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colLateness')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colWorked')}</th>
                      <th className="text-end px-4 py-3 font-medium">{t('colShiftPay')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colStatus')}</th>
                      {canManagePayroll && (
                        <th className="text-end px-4 py-3 font-medium">{t('colActions')}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {logs.length === 0 ? (
                      <tr>
                        <td
                          colSpan={canManagePayroll ? 10 : 9}
                          className="text-center text-muted-foreground py-10"
                        >
                          {t('noLogsFound')}
                        </td>
                      </tr>
                    ) : (
                      logs.map((entry) => (
                        <tr
                          key={entry.id}
                          className={entry.status === 'voided' ? 'opacity-50' : ''}
                        >
                          <td className="px-4 py-3">
                            <p className="font-medium text-foreground">{entry.staff_name}</p>
                            <p className="text-xs text-muted-foreground">
                              {roleLabel(entry.staff_role)}
                            </p>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <Ltr>{entry.business_date}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-xs text-muted-foreground">
                            {entry.scheduled_start_time && entry.scheduled_end_time ? (
                              <Ltr>
                                {`${entry.scheduled_start_time}–${entry.scheduled_end_time}`}
                              </Ltr>
                            ) : (
                              t('flexibleShift')
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div>
                              <Ltr>{formatTime(entry.clock_in_at)}</Ltr>
                            </div>
                            <span className="text-[11px] text-muted-foreground">
                              {entry.clock_in_method === 'pin' ? t('methodPin') : t('methodManual')}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {entry.clock_out_at ? (
                              <>
                                <div>
                                  <Ltr>{formatTime(entry.clock_out_at)}</Ltr>
                                </div>
                                <span className="text-[11px] text-muted-foreground">
                                  {entry.clock_out_method === 'pin'
                                    ? t('methodPin')
                                    : t('methodManual')}
                                </span>
                              </>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex flex-wrap gap-1">
                              {entry.late_minutes > 0 ? (
                                <Badge
                                  variant="outline"
                                  className="border-amber-400 text-amber-700 dark:text-amber-300"
                                >
                                  {t('lateBadge', { minutes: entry.late_minutes })}
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="border-emerald-300 text-emerald-700 dark:text-emerald-300"
                                >
                                  {t('onTimeBadge')}
                                </Badge>
                              )}
                              {entry.early_leave_minutes > 0 && (
                                <Badge variant="secondary">
                                  {t('earlyLeaveBadge', { minutes: entry.early_leave_minutes })}
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <Ltr>{formatDurationHm(entry.worked_minutes, t)}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-end font-medium">
                            {entry.pay_amount !== null && entry.pay_amount !== undefined ? (
                              <Ltr>{fmtCurrency(entry.pay_amount)}</Ltr>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <Badge
                              variant={
                                entry.status === 'open'
                                  ? 'default'
                                  : entry.status === 'closed'
                                    ? 'secondary'
                                    : 'destructive'
                              }
                            >
                              {entry.status === 'open'
                                ? t('statusOpen')
                                : entry.status === 'closed'
                                  ? t('statusClosed')
                                  : t('statusVoided')}
                            </Badge>
                          </td>
                          {canManagePayroll && (
                            <td className="px-4 py-3 whitespace-nowrap text-end">
                              {entry.status !== 'voided' && (
                                <div className="inline-flex items-center gap-1">
                                  {entry.status === 'open' && (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => void handleForceClockOut(entry)}
                                    >
                                      {t('forceClockOut')}
                                    </Button>
                                  )}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    aria-label={tCommon('edit')}
                                    onClick={() => openEditLogModal(entry)}
                                  >
                                    <Edit size={14} />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="text-red-500 hover:text-red-700"
                                    aria-label={t('voidLogTitle')}
                                    onClick={() => {
                                      setVoidLogTarget(entry);
                                      setVoidLogReason('');
                                    }}
                                  >
                                    <Trash2 size={14} />
                                  </Button>
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </TabsContent>
        )}

        {canViewPayroll && (
          <TabsContent value="payroll" className="space-y-4">
            <Card>
              <CardContent className="p-4 flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t('filterFrom')}
                  </label>
                  <DatePickerInput
                    type="date"
                    value={payFrom}
                    onChange={(e) => setPayFrom(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t('filterTo')}
                  </label>
                  <DatePickerInput
                    type="date"
                    value={payTo}
                    onChange={(e) => setPayTo(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t('filterStaff')}
                  </label>
                  <select
                    value={payStaffId}
                    onChange={(e) => setPayStaffId(e.target.value)}
                    className="h-9 rounded-lg border border-border bg-card px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                  >
                    <option value="">{t('allStaff')}</option>
                    {staffOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="ms-auto flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void loadPayroll()}
                    disabled={payrollLoading}
                  >
                    <RefreshCw size={14} className="me-1" />
                    {t('refresh')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleExportCsv()}
                    disabled={exportingCsv}
                  >
                    <Download size={14} className="me-1" />
                    {t('exportCsvButton')}
                  </Button>
                </div>
              </CardContent>
            </Card>

            {payroll && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('totalWorkedHours')}</p>
                    <p className="text-2xl font-bold mt-1">
                      <Ltr>{formatDurationHm(payroll.totals.total_worked_minutes, t)}</Ltr>
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      <Ltr>{t('hoursDecimal', { hours: payroll.totals.total_worked_hours })}</Ltr>
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('totalLateMinutes')}</p>
                    <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">
                      <Ltr>{t('minutesUnit', { minutes: payroll.totals.total_late_minutes })}</Ltr>
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {t('lateShiftsSub', { count: payroll.totals.late_shifts_count })}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('totalGrossPay')}</p>
                    <p className="text-2xl font-bold text-foreground mt-1">
                      <Ltr>{fmtCurrency(payroll.totals.gross_pay)}</Ltr>
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-muted-foreground">{t('totalRemainingDue')}</p>
                    <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                      <Ltr>{fmtCurrency(payroll.totals.remaining_due)}</Ltr>
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {t('totalPaidNet')}: <Ltr>{fmtCurrency(payroll.totals.total_net_paid)}</Ltr>
                    </p>
                  </CardContent>
                </Card>
              </div>
            )}

            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="text-start px-4 py-3 font-medium">{t('colStaff')}</th>
                      <th className="text-end px-4 py-3 font-medium">{t('colHourlyRate')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colSchedule')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colShiftsCount')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colWorked')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colLateness')}</th>
                      <th className="text-end px-4 py-3 font-medium">{t('colGrossPay')}</th>
                      <th className="text-end px-4 py-3 font-medium">{t('colPaid')}</th>
                      <th className="text-end px-4 py-3 font-medium">{t('colRemaining')}</th>
                      {canManagePayroll && (
                        <th className="text-end px-4 py-3 font-medium">{t('colActions')}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {!payroll || payroll.staff.length === 0 ? (
                      <tr>
                        <td
                          colSpan={canManagePayroll ? 10 : 9}
                          className="text-center text-muted-foreground py-10"
                        >
                          {t('noPayrollData')}
                        </td>
                      </tr>
                    ) : (
                      payroll.staff.map((member) => (
                        <tr key={member.user_id}>
                          <td className="px-4 py-3">
                            <p className="font-medium text-foreground">{member.staff_name}</p>
                            <p className="text-xs text-muted-foreground">
                              {roleLabel(member.staff_role)}
                            </p>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-end font-medium">
                            <Ltr>{fmtCurrency(member.hourly_rate)}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-xs text-muted-foreground">
                            {member.shift_start_time && member.shift_end_time ? (
                              <Ltr>
                                {`${member.shift_start_time}–${member.shift_end_time}`}
                              </Ltr>
                            ) : (
                              t('flexibleShift')
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span>{member.closed_shifts_count}</span>
                            {member.open_shifts_count > 0 && (
                              <Badge
                                variant="outline"
                                className="ms-1.5 border-amber-400 text-amber-700 dark:text-amber-300"
                              >
                                <AlertTriangle size={11} className="me-1" />
                                {t('openShiftWarning', { count: member.open_shifts_count })}
                              </Badge>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div>
                              <Ltr>{formatDurationHm(member.total_worked_minutes, t)}</Ltr>
                            </div>
                            <span className="text-xs text-muted-foreground">
                              <Ltr>{t('hoursDecimal', { hours: member.total_worked_hours })}</Ltr>
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {member.total_late_minutes > 0 ? (
                              <Badge
                                variant="outline"
                                className="border-amber-400 text-amber-700 dark:text-amber-300"
                              >
                                <Ltr>
                                  {t('minutesUnit', { minutes: member.total_late_minutes })}
                                </Ltr>
                              </Badge>
                            ) : (
                              <span className="text-xs text-muted-foreground">0m</span>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-end font-semibold">
                            <Ltr>{fmtCurrency(member.gross_pay)}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-end text-muted-foreground">
                            <Ltr>{fmtCurrency(member.total_net_paid)}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-end font-semibold text-emerald-600 dark:text-emerald-400">
                            <Ltr>{fmtCurrency(member.remaining_due)}</Ltr>
                          </td>
                          {canManagePayroll && (
                            <td className="px-4 py-3 whitespace-nowrap text-end">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={t('editPayScheduleTitle')}
                                  onClick={() => openCompensationModal(member)}
                                >
                                  <Edit size={14} />
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="gap-1"
                                  onClick={() => openPayoutModal(member)}
                                >
                                  <Banknote size={14} />
                                  <span>{t('recordPayoutButton')}</span>
                                </Button>
                              </div>
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">{t('payoutHistoryTitle')}</CardTitle>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="text-start px-4 py-3 font-medium">{t('colStaff')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colPeriod')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colDate')}</th>
                      <th className="text-start px-4 py-3 font-medium">
                        {t('paymentMethodLabel')}
                      </th>
                      <th className="text-end px-4 py-3 font-medium">{t('basePayLabel')}</th>
                      <th className="text-end px-4 py-3 font-medium">{t('colNetPaid')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colRecordedBy')}</th>
                      <th className="text-start px-4 py-3 font-medium">{t('colStatus')}</th>
                      {canManagePayroll && (
                        <th className="text-end px-4 py-3 font-medium">{t('colActions')}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {payments.length === 0 ? (
                      <tr>
                        <td
                          colSpan={canManagePayroll ? 9 : 8}
                          className="text-center text-muted-foreground py-8"
                        >
                          {t('noPayoutsFound')}
                        </td>
                      </tr>
                    ) : (
                      payments.map((p) => (
                        <tr key={p.id} className={p.status === 'voided' ? 'opacity-50' : ''}>
                          <td className="px-4 py-3 font-medium">{p.staff_name}</td>
                          <td className="px-4 py-3 whitespace-nowrap text-xs">
                            <Ltr>{`${p.period_start} → ${p.period_end}`}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-xs">
                            <Ltr>{formatDate(p.paid_at)}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {paymentMethodLabel(p.payment_method)}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-end">
                            <div>
                              <Ltr>{fmtCurrency(p.base_pay)}</Ltr>
                            </div>
                            {(p.bonus_amount > 0 || p.deduction_amount > 0) && (
                              <span className="text-[11px] text-muted-foreground">
                                <Ltr>
                                  {t('bonusAndDeductionSummary', {
                                    bonus: fmtCurrency(p.bonus_amount),
                                    deduction: fmtCurrency(p.deduction_amount),
                                  })}
                                </Ltr>
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-end font-semibold">
                            <Ltr>{fmtCurrency(p.net_pay)}</Ltr>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-xs text-muted-foreground">
                            {p.created_by_name || '—'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <Badge variant={p.status === 'paid' ? 'secondary' : 'destructive'}>
                              {p.status === 'paid' ? t('statusPaid') : t('statusVoided')}
                            </Badge>
                          </td>
                          {canManagePayroll && (
                            <td className="px-4 py-3 whitespace-nowrap text-end">
                              {p.status === 'paid' && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="text-red-500 hover:text-red-700"
                                  aria-label={t('voidPayoutTitle')}
                                  onClick={() => {
                                    setVoidPayoutTarget(p);
                                    setVoidPayoutReason('');
                                  }}
                                >
                                  <Trash2 size={14} />
                                </Button>
                              )}
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>

      {/* Manual / Edit Attendance Dialog */}
      <Dialog open={logDialogOpen} onOpenChange={setLogDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingLog ? t('editLogTitle') : t('manualLogTitle')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveLog} className="space-y-4">
            {!editingLog && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {t('filterStaff')}
                </label>
                <select
                  value={logFormUserId}
                  onChange={(e) => setLogFormUserId(e.target.value)}
                  required
                  className="w-full h-9 rounded-lg border border-border bg-card px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                >
                  {staffOptions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('clockInTimeLabel')}
              </label>
              <DatePickerInput
                type="datetime-local"
                value={logFormClockIn}
                onChange={(e) => setLogFormClockIn(e.target.value)}
                required
                className="w-full"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('clockOutTimeLabel')}
              </label>
              <DatePickerInput
                type="datetime-local"
                value={logFormClockOut}
                onChange={(e) => setLogFormClockOut(e.target.value)}
                className="w-full"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('shiftNoteLabel')}
              </label>
              <input
                type="text"
                value={logFormNotes}
                onChange={(e) => setLogFormNotes(e.target.value)}
                maxLength={500}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setLogDialogOpen(false)}>
                {tCommon('cancel')}
              </Button>
              <Button type="submit" disabled={savingLog}>
                {tCommon('save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Void Attendance Dialog */}
      <Dialog
        open={Boolean(voidLogTarget)}
        onOpenChange={(open) => {
          if (!open) setVoidLogTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('voidLogTitle')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleConfirmVoidLog} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('voidReasonLabel')}
              </label>
              <input
                type="text"
                value={voidLogReason}
                onChange={(e) => setVoidLogReason(e.target.value)}
                placeholder={t('voidReasonPlaceholder')}
                maxLength={500}
                required
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setVoidLogTarget(null)}>
                {tCommon('cancel')}
              </Button>
              <Button type="submit" variant="destructive" disabled={voidingLog}>
                {tCommon('confirm')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Rate & Shift Schedule Dialog */}
      <Dialog
        open={Boolean(compTarget)}
        onOpenChange={(open) => {
          if (!open) setCompTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t('editPayScheduleTitle')}
              {compTarget ? ` — ${compTarget.staff_name}` : ''}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveCompensation} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {tStaff('hourlyRateLabel')}
              </label>
              <CurrencyAmountInput
                value={compHourlyRate}
                onValueChange={setCompHourlyRate}
                format={amountFormat}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                dir="ltr"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {tStaff('shiftStartLabel')}
                </label>
                <DatePickerInput
                  type="time"
                  value={compShiftStart}
                  onChange={(e) => setCompShiftStart(e.target.value)}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {tStaff('shiftEndLabel')}
                </label>
                <DatePickerInput
                  type="time"
                  value={compShiftEnd}
                  onChange={(e) => setCompShiftEnd(e.target.value)}
                  className="w-full"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {tStaff('lateGraceLabel')}
              </label>
              <input
                type="number"
                min="0"
                max="240"
                step="1"
                value={compGraceMinutes}
                onChange={(e) => setCompGraceMinutes(e.target.value)}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                dir="ltr"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCompTarget(null)}>
                {tCommon('cancel')}
              </Button>
              <Button type="submit" disabled={savingComp}>
                {tCommon('save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Record Salary Payout Dialog */}
      <Dialog
        open={Boolean(payoutTarget)}
        onOpenChange={(open) => {
          if (!open) setPayoutTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t('recordPayoutTitle')}
              {payoutTarget ? ` — ${payoutTarget.staff_name}` : ''}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreatePayout} className="space-y-4">
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t('colPeriod')}</span>
                <Ltr>{`${payFrom} → ${payTo}`}</Ltr>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t('colWorked')}</span>
                <Ltr>{formatDurationHm(payoutTarget?.total_worked_minutes, t)}</Ltr>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('basePayLabel')}
              </label>
              <CurrencyAmountInput
                value={payoutBasePay}
                onValueChange={setPayoutBasePay}
                format={amountFormat}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                dir="ltr"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {t('bonusLabel')}
                </label>
                <CurrencyAmountInput
                  value={payoutBonus}
                  onValueChange={setPayoutBonus}
                  format={amountFormat}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                  dir="ltr"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {t('deductionLabel')}
                </label>
                <CurrencyAmountInput
                  value={payoutDeduction}
                  onValueChange={setPayoutDeduction}
                  format={amountFormat}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                  dir="ltr"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('paymentMethodLabel')}
              </label>
              <select
                value={payoutMethod}
                onChange={(e) =>
                  setPayoutMethod(e.target.value as 'cash' | 'bank_transfer' | 'other')
                }
                className="w-full h-9 rounded-lg border border-border bg-card px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
              >
                <option value="cash">{t('methodCash')}</option>
                <option value="bank_transfer">{t('methodBankTransfer')}</option>
                <option value="other">{t('methodOther')}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('notesLabel')}
              </label>
              <input
                type="text"
                value={payoutNotes}
                onChange={(e) => setPayoutNotes(e.target.value)}
                maxLength={500}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2 bg-muted/30">
              <span className="text-sm font-medium">{t('netPayLabel')}</span>
              <span className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                <Ltr>{fmtCurrency(Math.max(0, computedNetPayout))}</Ltr>
              </span>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPayoutTarget(null)}>
                {tCommon('cancel')}
              </Button>
              <Button type="submit" disabled={savingPayout || computedNetPayout < 0}>
                {t('recordPayoutButton')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Void Payout Dialog */}
      <Dialog
        open={Boolean(voidPayoutTarget)}
        onOpenChange={(open) => {
          if (!open) setVoidPayoutTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('voidPayoutTitle')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleConfirmVoidPayout} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                {t('voidReasonLabel')}
              </label>
              <input
                type="text"
                value={voidPayoutReason}
                onChange={(e) => setVoidPayoutReason(e.target.value)}
                placeholder={t('voidReasonPlaceholder')}
                maxLength={500}
                required
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setVoidPayoutTarget(null)}>
                {tCommon('cancel')}
              </Button>
              <Button type="submit" variant="destructive" disabled={voidingPayout}>
                {tCommon('confirm')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
