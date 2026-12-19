'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw, Wallet } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { usePortal } from '@/components/PortalContext';
import { useLang } from '@/lib/i18n';
import { currentBusinessDate, dayBoundsUtc } from '@/lib/business-date';
import {
  downloadCsv,
  formatCurrency,
  formatDateTime,
  minorFactorForDigits,
  parsePaymentDetails,
} from '@/lib/format';
import type {
  BillRow,
  CashClosureRow,
  CashDrawerMovementRow,
  CashSessionRow,
  RefundRow,
  StaffRow,
} from '@/lib/types';

export default function CashPage() {
  const supabase = useMemo(() => createClient(), []);
  const { activeStore } = usePortal();
  const { lang } = useLang();
  const ar = lang === 'ar';

  const tz = activeStore?.timezone || 'Africa/Cairo';
  const dayStart = activeStore?.business_day_start_time || '00:00';
  const currency = activeStore?.currency || 'EGP';
  const digits = activeStore?.currency_fraction_digits ?? 2;
  const minorFactor = minorFactorForDigits(digits);

  const today = useMemo(() => currentBusinessDate(tz, dayStart), [tz, dayStart]);
  const [loading, setLoading] = useState(true);

  const [sessions, setSessions] = useState<CashSessionRow[]>([]);
  const [closures, setClosures] = useState<CashClosureRow[]>([]);
  const [todayBills, setTodayBills] = useState<BillRow[]>([]);
  const [todayRefunds, setTodayRefunds] = useState<RefundRow[]>([]);
  const [todayMovements, setTodayMovements] = useState<CashDrawerMovementRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);

  const loadCash = useCallback(async () => {
    if (!activeStore) return;
    const storeId = activeStore.id;
    const [startIso, endIso] = dayBoundsUtc(today, tz, dayStart);

    const [sessRes, closRes, billsRes, refRes, movRes, staffRes] = await Promise.all([
      supabase
        .from('pos_cash_sessions')
        .select('*')
        .eq('store_id', storeId)
        .order('opened_at', { ascending: false })
        .limit(30),
      supabase
        .from('pos_cash_closures')
        .select('*')
        .eq('store_id', storeId)
        .order('business_date', { ascending: false })
        .order('id', { ascending: false })
        .limit(60),
      fetchAllRows<BillRow>((from, to) =>
        supabase
          .from('pos_bills')
          .select('*')
          .eq('store_id', storeId)
          .gte('paid_at', startIso)
          .lt('paid_at', endIso)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<RefundRow>((from, to) =>
        supabase
          .from('pos_refunds')
          .select('*')
          .eq('store_id', storeId)
          .gte('created_at', startIso)
          .lt('created_at', endIso)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<CashDrawerMovementRow>((from, to) =>
        supabase
          .from('pos_cash_drawer_movements')
          .select('*')
          .eq('store_id', storeId)
          .eq('business_date', today)
          .is('voided_at', null)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<StaffRow>((from, to) =>
        supabase
          .from('pos_staff')
          .select('*')
          .eq('store_id', storeId)
          .order('id', { ascending: true })
          .range(from, to),
      ),
    ]);

    setSessions((sessRes.data ?? []) as CashSessionRow[]);
    setClosures((closRes.data ?? []) as CashClosureRow[]);
    setTodayBills(billsRes.data);
    setTodayRefunds(refRes.data);
    setTodayMovements(movRes.data);
    setStaff(staffRes.data);
    setLoading(false);
  }, [activeStore, today, tz, dayStart, supabase]);

  useEffect(() => {
    setLoading(true);
    void loadCash();
  }, [loadCash]);

  useEffect(() => {
    if (!activeStore) return;
    const channel = supabase
      .channel(`cash-live-${activeStore.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_cash_sessions', filter: `store_id=eq.${activeStore.id}` },
        () => void loadCash(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_cash_closures', filter: `store_id=eq.${activeStore.id}` },
        () => void loadCash(),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeStore, loadCash, supabase]);

  const staffMap = useMemo(() => new Map(staff.map((s) => [s.id, s.name])), [staff]);
  const openSession = sessions.find((s) => s.status === 'open');

  // Live X-Report summary for today / open shift
  const liveX = useMemo(() => {
    let cashSales = 0;
    let totalCollected = 0;
    for (const b of todayBills) {
      totalCollected += Number(b.paid_amount || 0);
      const lines = parsePaymentDetails(b.payment_details);
      if (lines.length === 0) cashSales += Number(b.paid_amount || 0);
      else {
        for (const l of lines) {
          if (l.method.toLowerCase() === 'cash') cashSales += l.amount;
        }
      }
    }
    let cashRefunds = 0;
    let totalRefunds = 0;
    for (const r of todayRefunds) {
      const amt = Number(r.amount_cents || 0) / minorFactor;
      totalRefunds += amt;
      if (r.method.toLowerCase() === 'cash') cashRefunds += amt;
    }

    let openingFloat = openSession ? Number(openSession.opening_float_cents || 0) / minorFactor : 0;
    let payIn = 0;
    let payOut = 0;
    let safeDrop = 0;
    for (const m of todayMovements) {
      const amt = Number(m.amount_cents || 0) / minorFactor;
      if (m.movement_type === 'opening_float' && !openSession) openingFloat += amt;
      if (m.movement_type === 'pay_in') payIn += amt;
      if (m.movement_type === 'pay_out') payOut += amt;
      if (m.movement_type === 'safe_drop') safeDrop += amt;
    }

    const expectedCash = openingFloat + cashSales - cashRefunds + payIn - payOut - safeDrop;
    return {
      openingFloat,
      cashSales,
      totalCollected,
      totalRefunds,
      payIn,
      payOut,
      safeDrop,
      expectedCash,
    };
  }, [todayBills, todayRefunds, todayMovements, openSession, minorFactor]);

  const exportClosures = () => {
    downloadCsv(
      `cash-closures-${today}.csv`,
      [
        'Z #',
        'Scope',
        'Business Date',
        'Opening Float',
        'Expected Cash',
        'Counted Cash',
        'Variance',
        'Net Collected',
        'Bills',
        'Refunds',
      ],
      closures.map((c) => [
        c.z_number ?? '',
        c.scope,
        c.business_date,
        (c.opening_float_cents / minorFactor).toFixed(digits),
        (c.expected_cash_cents / minorFactor).toFixed(digits),
        (c.counted_cash_cents / minorFactor).toFixed(digits),
        (c.variance_cents / minorFactor).toFixed(digits),
        (c.net_collected_cents / minorFactor).toFixed(digits),
        c.bill_count,
        c.refund_count,
      ]),
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">
            {ar ? 'الورديات وتقارير الدرج (X / Z)' : 'Cash Shifts & Drawer Reports (X / Z)'}
          </h1>
          <p className="text-xs text-[var(--muted)] mt-1">
            {ar ? `تاريخ العمل الحالي: ${today}` : `Current business date: ${today}`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadCash()}
            className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)]"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={exportClosures}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand)] text-white px-3 py-1.5 text-xs font-medium"
          >
            <Download size={14} />
            <span>{ar ? 'تصدير Z-Reports' : 'Export Z-Reports'}</span>
          </button>
        </div>
      </div>

      {/* Live X-Report Card */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wallet size={18} className="text-[var(--brand)]" />
            <h2 className="font-semibold text-base">
              {ar ? 'تقرير X اللحظي (اليوم الحالي)' : 'Live X-Report (Current Business Day)'}
            </h2>
          </div>
          {openSession ? (
            <span className="rounded-full bg-emerald-100 text-emerald-800 px-3 py-0.5 text-xs font-semibold">
              {ar
                ? `وردية مفتوحة — ${openSession.opened_by_name || staffMap.get(openSession.opened_by || '') || 'كاشير'}`
                : `Open Shift — ${openSession.opened_by_name || staffMap.get(openSession.opened_by || '') || 'Cashier'}`}
            </span>
          ) : (
            <span className="rounded-full bg-stone-100 text-stone-700 px-3 py-0.5 text-xs font-semibold">
              {ar ? 'لا توجد وردية مفتوحة حالياً' : 'No open shift'}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <StatBox label={ar ? 'رصيد افتتاح الدرج' : 'Opening Float'} val={formatCurrency(liveX.openingFloat, currency, digits, lang)} />
          <StatBox label={ar ? 'مبيعات الكاش' : 'Cash Sales'} val={formatCurrency(liveX.cashSales, currency, digits, lang)} />
          <StatBox label={ar ? 'إيداع / سحب درج' : 'Pay-In / Out / Drop'} val={`${formatCurrency(liveX.payIn, currency, digits, lang)} / -${formatCurrency(liveX.payOut + liveX.safeDrop, currency, digits, lang)}`} />
          <StatBox label={ar ? 'النقدية المتوقعة بالدرج' : 'Expected Cash in Drawer'} val={formatCurrency(liveX.expectedCash, currency, digits, lang)} highlight />
        </div>
      </section>

      {/* Open / Recent Cash Sessions */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        <div className="px-4 py-3 border-b border-[var(--border)] font-semibold text-sm">
          {ar ? 'سجل الورديات' : 'Cash Sessions'}
        </div>
        <table className="w-full text-xs">
          <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
            <tr>
              <th className="text-start px-4 py-2.5">#</th>
              <th className="text-start px-4 py-2.5">{ar ? 'فتح بواسطة' : 'Opened By'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'وقت الفتح' : 'Opened At'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'العهدة الافتتاحية' : 'Opening Float'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'الحالة' : 'Status'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'وقت الإغلاق' : 'Closed At'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {sessions.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">
                  {ar ? 'لا توجد ورديات مسجلة.' : 'No cash sessions.'}
                </td>
              </tr>
            ) : (
              sessions.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2.5 font-mono">{s.id}</td>
                  <td className="px-4 py-2.5">{s.opened_by_name || staffMap.get(s.opened_by || '') || '—'}</td>
                  <td className="px-4 py-2.5">{formatDateTime(s.opened_at, tz, lang)}</td>
                  <td className="px-4 py-2.5">{formatCurrency(Number(s.opening_float_cents || 0) / minorFactor, currency, digits, lang)}</td>
                  <td className="px-4 py-2.5">
                    <span className={`rounded-full px-2 py-0.5 font-semibold ${s.status === 'open' ? 'bg-emerald-100 text-emerald-800' : 'bg-stone-100 text-stone-700'}`}>
                      {s.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">{formatDateTime(s.closed_at, tz, lang)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {/* Z-Reports / Cash Closures */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        <div className="px-4 py-3 border-b border-[var(--border)] font-semibold text-sm">
          {ar ? 'تقارير الإغلاق (Z-Reports)' : 'Archived Z-Reports (Cash Closures)'}
        </div>
        <table className="w-full text-xs">
          <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
            <tr>
              <th className="text-start px-4 py-2.5">Z #</th>
              <th className="text-start px-4 py-2.5">{ar ? 'النوع' : 'Scope'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'تاريخ العمل' : 'Date'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'صافي التحصيل' : 'Net Collected'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'المتوقع' : 'Expected'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'المعدود' : 'Counted'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'العجز / الزيادة' : 'Variance'}</th>
              <th className="text-start px-4 py-2.5">{ar ? 'أغلق بواسطة' : 'Closed By'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {closures.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-6 text-center text-[var(--muted)]">
                  {ar ? 'لا توجد إغلاقات مسجلة بعد.' : 'No cash closures recorded yet.'}
                </td>
              </tr>
            ) : (
              closures.map((c) => {
                const variance = Number(c.variance_cents || 0) / minorFactor;
                return (
                  <tr key={c.id}>
                    <td className="px-4 py-2.5 font-mono font-bold">{c.z_number ?? c.id}</td>
                    <td className="px-4 py-2.5">{c.scope}</td>
                    <td className="px-4 py-2.5 font-mono">{c.business_date}</td>
                    <td className="px-4 py-2.5 font-semibold">{formatCurrency(Number(c.net_collected_cents || 0) / minorFactor, currency, digits, lang)}</td>
                    <td className="px-4 py-2.5">{formatCurrency(Number(c.expected_cash_cents || 0) / minorFactor, currency, digits, lang)}</td>
                    <td className="px-4 py-2.5">{formatCurrency(Number(c.counted_cash_cents || 0) / minorFactor, currency, digits, lang)}</td>
                    <td className={`px-4 py-2.5 font-bold ${variance < 0 ? 'text-red-700' : variance > 0 ? 'text-emerald-700' : ''}`}>
                      {formatCurrency(variance, currency, digits, lang)}
                    </td>
                    <td className="px-4 py-2.5">{c.closed_by ? staffMap.get(c.closed_by) || c.closed_by : '—'}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function StatBox({ label, val, highlight = false }: { label: string; val: string; highlight?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${highlight ? 'bg-[var(--brand-soft)]/50 border-[var(--brand)]/30' : 'bg-[var(--surface-muted)] border-[var(--border)]'}`}>
      <p className="text-[11px] text-[var(--muted)]">{label}</p>
      <p className="font-bold text-sm mt-1">{val}</p>
    </div>
  );
}
