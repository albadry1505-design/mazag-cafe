'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useCurrencyUnitAdapter } from '@/hooks/useCurrencyUnitAdapter';
import { getCurrencyMinorUnitFactor } from '@/lib/countries';
import { displayAmountToCents } from '@/lib/money';
import { printerService } from '@/lib/printer/PrinterService';
import type { DayShiftDetail, DayShiftsSummary } from '@/hooks/useCashClose';

export interface BusinessDayLiveSummary {
  period_start: string;
  period_end: string;
  opening_float_cents: number;
  expected_cash_cents: number;
  gross_collected_cents: number;
  refunded_cents: number;
  net_collected_cents: number;
  bill_count: number;
  refund_count: number;
  pay_in_cents: number;
  pay_out_cents: number;
  safe_drop_cents: number;
  payment_methods: { method: string; count: number; total_cents: number }[];
  staff_sales: {
    user_id: string;
    name: string;
    role: string;
    revenue_cents: number;
    orderCount: number;
  }[];
  tax_components: unknown[];
}

export interface BusinessDayZReport {
  id: number;
  scope: string;
  business_date: string;
  period_start: string;
  period_end: string;
  opening_float_cents: number;
  expected_cash_cents: number;
  counted_cash_cents: number;
  variance_cents: number;
  gross_collected_cents: number;
  refunded_cents: number;
  net_collected_cents: number;
  bill_count: number;
  refund_count: number;
  payment_methods: { method: string; count: number; total_cents: number }[];
  staff_sales: {
    user_id: string;
    name: string;
    role: string;
    revenue_cents: number;
    orderCount: number;
  }[];
  tax_components: unknown[];
  pay_in_cents: number;
  pay_out_cents: number;
  safe_drop_cents: number;
  cash_movements: {
    id: number;
    movement_type: string;
    amount_cents: number;
    reason: string | null;
  }[];
  z_number: number;
  closed_by: string;
  closed_by_name: string;
  notes: string | null;
  created_at: string;
}

export interface BusinessDayDetail {
  id: number;
  day_number: number;
  status: 'open' | 'closed';
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  opening_float_cents: number;
  closed_by: string | null;
  closed_by_name: string | null;
  closed_at: string | null;
  closure_id: number | null;
  notes: string | null;
  live?: BusinessDayLiveSummary;
  zReport: BusinessDayZReport | null;
  dayShifts: DayShiftDetail[];
  dayShiftsSummary: DayShiftsSummary | null;
  openShifts: {
    id: number;
    opened_by: string;
    opened_by_name: string;
    opened_at: string;
  }[];
  unpaidOrders: {
    count: number;
    bill_count: number;
    pending_cents: number;
  } | null;
}

export function useBusinessDay() {
  const { currentTenant, user } = useAuthStore();
  const t = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const fmt = useFormatCurrency();
  const unitAdapter = useCurrencyUnitAdapter();
  const minorFactor = getCurrencyMinorUnitFactor(currentTenant?.currency || '');

  const [currentDay, setCurrentDay] = useState<BusinessDayDetail | null>(null);
  const [latestClosedDay, setLatestClosedDay] = useState<BusinessDayDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'open' | 'close' | 'closed-view'>('open');
  const [viewedClosedDay, setViewedClosedDay] = useState<BusinessDayDetail | null>(null);
  const [floatInput, setFloatInput] = useState('0');
  const [countedInput, setCountedInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [hasPrintedFresh, setHasPrintedFresh] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await api.get('/business-days/current');
      const openDay = (res.data?.day ?? null) as BusinessDayDetail | null;
      const lastClosed = (res.data?.latest_closed_day ?? null) as BusinessDayDetail | null;
      setCurrentDay(openDay);
      setLatestClosedDay(lastClosed);
      return { openDay, lastClosed };
    } catch {
      return { openDay: null, lastClosed: null };
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/business-days/current')
      .then((res) => {
        if (cancelled) return;
        setCurrentDay((res.data?.day ?? null) as BusinessDayDetail | null);
        setLatestClosedDay((res.data?.latest_closed_day ?? null) as BusinessDayDetail | null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onChange = () => {
      void refresh();
    };
    window.addEventListener('flo-shift-changed', onChange);
    window.addEventListener('flo-day-closed', onChange);
    window.addEventListener('flo-day-opened', onChange);
    return () => {
      window.removeEventListener('flo-shift-changed', onChange);
      window.removeEventListener('flo-day-closed', onChange);
      window.removeEventListener('flo-day-opened', onChange);
    };
  }, [refresh]);

  const openModal = useCallback(
    async (preferredMode?: 'open' | 'close' | 'closed-view') => {
      setSubmitError(null);
      setNotesInput('');
      setCountedInput('');
      setHasPrintedFresh(false);
      const { openDay, lastClosed } = await refresh();
      if (preferredMode === 'closed-view' && lastClosed) {
        setViewedClosedDay(lastClosed);
        setModalMode('closed-view');
        setModalOpen(true);
        return;
      }
      if (openDay) {
        setViewedClosedDay(null);
        setModalMode('close');
      } else {
        const defaultFloat =
          lastClosed?.zReport?.counted_cash_cents != null
            ? unitAdapter.toDisplay(lastClosed.zReport.counted_cash_cents / minorFactor).toString()
            : '0';
        setFloatInput(defaultFloat);
        setViewedClosedDay(null);
        setModalMode('open');
      }
      setModalOpen(true);
    },
    [minorFactor, refresh, unitAdapter],
  );

  const displayToCents = (raw: string): number | null =>
    displayAmountToCents(raw, unitAdapter, minorFactor);

  const openDay = async () => {
    if (submittingRef.current) return;
    const floatCents = displayToCents(floatInput);
    if (floatCents === null) {
      setSubmitError(t('movementAmountRequired'));
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const trimmedNotes = notesInput.trim();
      const res = await api.post('/business-days/open', {
        opening_float_cents: floatCents,
        ...(trimmedNotes ? { notes: trimmedNotes } : {}),
      });
      const opened = res.data?.day as BusinessDayDetail;
      setCurrentDay(opened);
      setModalOpen(false);
      setNotesInput('');
      toast.success(t('businessDayOpened', { number: opened.day_number }));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('flo-day-opened', { detail: { day: opened } }));
      }
    } catch (err: unknown) {
      setSubmitError(
        axios.isAxiosError(err) ? err.response?.data?.error || err.message : 'Open day failed',
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const closeDay = async () => {
    if (!currentDay || submittingRef.current) return;
    const countedCents = displayToCents(countedInput);
    if (countedCents === null) {
      setSubmitError(t('movementAmountRequired'));
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const trimmedNotes = notesInput.trim();
      const res = await api.post(`/business-days/${currentDay.id}/close`, {
        counted_cash_cents: countedCents,
        ...(trimmedNotes ? { notes: trimmedNotes } : {}),
      });
      const closed = res.data?.day as BusinessDayDetail;
      setCurrentDay(null);
      setLatestClosedDay(closed);
      setViewedClosedDay(closed);
      setModalMode('closed-view');
      setHasPrintedFresh(false);
      setCountedInput('');
      setNotesInput('');
      toast.success(t('dayClosedSuccess', { zNumber: closed.zReport?.z_number ?? '' }));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('flo-day-closed', { detail: { day: closed } }));
      }
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        const data = err.response.data as {
          display_code?: string;
          error?: string;
          blocking_shift?: { id: number; opened_by_name: string };
        };
        if (data?.display_code === 'open_shift_blocks_day_close' && data.blocking_shift) {
          setSubmitError(
            t('dayCloseOpenShiftBlocks', {
              id: data.blocking_shift.id,
              name: data.blocking_shift.opened_by_name,
            }),
          );
          return;
        }
      }
      setSubmitError(
        axios.isAxiosError(err) ? err.response?.data?.error || err.message : 'Close day failed',
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const printClosure = async (closureId: number, isReprint = false): Promise<boolean> => {
    setPrinting(true);
    try {
      const res = await api.post(`/cash-closures/${closureId}/print`, { isReprint });
      if (res.data?.webusb && Array.isArray(res.data.bytes)) {
        await printerService.print(Uint8Array.from(res.data.bytes));
        toast.success(t(isReprint ? 'reprintZ' : 'printZReport'));
        return true;
      }
      if (res.data?.success) {
        toast.success(t(isReprint ? 'reprintZ' : 'printZReport'));
        return true;
      }
      toast.error(tCommon('somethingWrong'));
      return false;
    } catch (err: unknown) {
      const msg = axios.isAxiosError(err)
        ? err.response?.data?.error || err.response?.data?.detail || err.message
        : 'Print failed';
      toast.error(msg);
      return false;
    } finally {
      setPrinting(false);
    }
  };

  const countedCentsOrNull = displayToCents(countedInput);
  const expectedCashCents = currentDay?.live?.expected_cash_cents ?? 0;
  const variancePreviewCents =
    countedCentsOrNull !== null ? countedCentsOrNull - expectedCashCents : null;

  return {
    currentDay,
    latestClosedDay,
    viewedClosedDay,
    setViewedClosedDay,
    loading,
    refresh,
    modalOpen,
    setModalOpen,
    modalMode,
    setModalMode,
    openModal,
    floatInput,
    setFloatInput,
    countedInput,
    setCountedInput,
    notesInput,
    setNotesInput,
    submitting,
    submitError,
    setSubmitError,
    printing,
    hasPrintedFresh,
    setHasPrintedFresh,
    expectedCashCents,
    countedValid: countedCentsOrNull !== null,
    variancePreviewCents,
    minorFactor,
    fmt,
    unitAdapter,
    t,
    tCommon,
    openDay,
    closeDay,
    printClosure,
  };
}

export type BusinessDayModel = ReturnType<typeof useBusinessDay>;
