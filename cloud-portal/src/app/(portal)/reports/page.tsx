'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { usePortal } from '@/components/PortalContext';
import { useLang } from '@/lib/i18n';
import {
  businessDateForInstant,
  currentBusinessDate,
  rangeBoundsUtc,
  shiftBusinessDate,
} from '@/lib/business-date';
import {
  downloadCsv,
  formatCurrency,
  formatDateTime,
  minorFactorForDigits,
} from '@/lib/format';
import type { BillRow, CustomerRow, RefundRow, StaffRow } from '@/lib/types';

type ReportTab = 'daily' | 'taxes' | 'refunds' | 'customers';

export default function ReportsPage() {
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
  const [fromDate, setFromDate] = useState(() => shiftBusinessDate(today, -6));
  const [toDate, setToDate] = useState(() => today);
  const [tab, setTab] = useState<ReportTab>('daily');
  const [loading, setLoading] = useState(true);

  const [bills, setBills] = useState<BillRow[]>([]);
  const [extraRefundBills, setExtraRefundBills] = useState<BillRow[]>([]);
  const [refunds, setRefunds] = useState<RefundRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);

  const loadReports = useCallback(async () => {
    if (!activeStore) return;
    const storeId = activeStore.id;
    const [startIso, endIso] = rangeBoundsUtc(
      fromDate <= toDate ? fromDate : toDate,
      toDate >= fromDate ? toDate : fromDate,
      tz,
      dayStart,
    );

    const [billsRes, refundsRes, customersRes, staffRes] = await Promise.all([
      fetchAllRows<BillRow>((from, to) =>
        supabase
          .from('pos_bills')
          .select('*')
          .eq('store_id', storeId)
          .gte('paid_at', startIso)
          .lt('paid_at', endIso)
          .order('paid_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      ),
      fetchAllRows<RefundRow>((from, to) =>
        supabase
          .from('pos_refunds')
          .select('*')
          .eq('store_id', storeId)
          .gte('created_at', startIso)
          .lt('created_at', endIso)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      ),
      fetchAllRows<CustomerRow>((from, to) =>
        supabase
          .from('pos_customers')
          .select('*')
          .eq('store_id', storeId)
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

    const billRows = billsRes.data;
    const refundRows = refundsRes.data;
    const billIdSet = new Set(billRows.map((b) => b.id));
    const missingBillIds = Array.from(
      new Set(refundRows.map((r) => r.bill_id).filter((id) => !billIdSet.has(id))),
    );
    const fetchedExtraBills: BillRow[] = [];
    for (let i = 0; i < missingBillIds.length; i += 200) {
      const chunk = missingBillIds.slice(i, i + 200);
      const { data } = await fetchAllRows<BillRow>((from, to) =>
        supabase
          .from('pos_bills')
          .select('*')
          .eq('store_id', storeId)
          .in('id', chunk)
          .order('id', { ascending: true })
          .range(from, to),
      );
      fetchedExtraBills.push(...data);
    }

    setBills(billRows);
    setExtraRefundBills(fetchedExtraBills);
    setRefunds(refundRows);
    setCustomers(customersRes.data);
    setStaff(staffRes.data);
    setLoading(false);
  }, [activeStore, fromDate, toDate, tz, dayStart, supabase]);

  useEffect(() => {
    setLoading(true);
    void loadReports();
  }, [loadReports]);

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const staffMap = useMemo(() => new Map(staff.map((s) => [s.id, s.name])), [staff]);
  const billById = useMemo(
    () => new Map([...extraRefundBills, ...bills].map((b) => [b.id, b])),
    [bills, extraRefundBills],
  );

  const dailyRows = useMemo(() => {
    const map = new Map<
      string,
      {
        date: string;
        bills: number;
        gross: number;
        refunds: number;
        net: number;
        tax: number;
        discounts: number;
      }
    >();

    for (const b of bills) {
      if (!b.paid_at) continue;
      const d = businessDateForInstant(b.paid_at, tz, dayStart);
      const cur = map.get(d) ?? {
        date: d,
        bills: 0,
        gross: 0,
        refunds: 0,
        net: 0,
        tax: 0,
        discounts: 0,
      };
      cur.bills += 1;
      cur.gross += Number(b.paid_amount || 0);
      cur.net += Number(b.paid_amount || 0);
      cur.tax += Number(b.tax_amount || 0);
      cur.discounts += Number(b.discount_amount || 0);
      map.set(d, cur);
    }

    for (const r of refunds) {
      if (!r.created_at) continue;
      const d = businessDateForInstant(r.created_at, tz, dayStart);
      const cur = map.get(d) ?? {
        date: d,
        bills: 0,
        gross: 0,
        refunds: 0,
        net: 0,
        tax: 0,
        discounts: 0,
      };
      const amt = Number(r.amount_cents || 0) / minorFactor;
      cur.refunds += amt;
      cur.net -= amt;
      map.set(d, cur);
    }

    return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [bills, refunds, tz, dayStart, minorFactor]);

  const taxRows = useMemo(() => {
    const map = new Map<string, { title: string; rate: number | null; taxAmount: number }>();
    const addBillTax = (b: BillRow, scale: number) => {
      if (scale === 0) return;
      const breakdown = Array.isArray(b.tax_breakdown)
        ? (b.tax_breakdown as Array<{ title?: string; name?: string; rate?: number; amount?: number }>)
        : [];
      if (breakdown.length === 0 && Number(b.tax_amount || 0) > 0) {
        const cur = map.get('Tax') ?? { title: ar ? 'ضريبة مجمعة' : 'Total Tax', rate: null, taxAmount: 0 };
        cur.taxAmount += Number(b.tax_amount || 0) * scale;
        map.set('Tax', cur);
      } else {
        for (const comp of breakdown) {
          const title = String(comp.title || comp.name || 'Tax');
          const rate = comp.rate !== undefined && comp.rate !== null ? Number(comp.rate) : null;
          const key = `${title}__${rate ?? ''}`;
          const cur = map.get(key) ?? { title, rate, taxAmount: 0 };
          cur.taxAmount += Number(comp.amount || 0) * scale;
          map.set(key, cur);
        }
      }
    };

    for (const b of bills) {
      addBillTax(b, 1);
    }

    const refundedRatioUsedByBill = new Map<number, number>();
    for (const r of refunds) {
      const b = billById.get(r.bill_id);
      const paidAmt = Number(b?.paid_amount || 0);
      if (!b || paidAmt <= 0) continue;
      const refundAmt = Number(r.amount_cents || 0) / minorFactor;
      const used = refundedRatioUsedByBill.get(b.id) ?? 0;
      const share = Math.max(0, Math.min(1 - used, refundAmt / paidAmt));
      if (share > 0) {
        refundedRatioUsedByBill.set(b.id, used + share);
        addBillTax(b, -share);
      }
    }

    return Array.from(map.values())
      .map((row) => ({ ...row, taxAmount: Math.max(0, row.taxAmount) }))
      .sort((a, b) => b.taxAmount - a.taxAmount);
  }, [bills, refunds, billById, minorFactor, ar]);

  const customerSalesRows = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; phone: string; billCount: number; totalSpent: number; lastVisit: string }
    >();
    for (const b of bills) {
      if (!b.customer_id) continue;
      const c = customerMap.get(b.customer_id);
      const cur = map.get(b.customer_id) ?? {
        id: b.customer_id,
        name: c?.name || b.customer_id,
        phone: c?.phone || '—',
        billCount: 0,
        totalSpent: 0,
        lastVisit: b.paid_at || '',
      };
      cur.billCount += 1;
      cur.totalSpent += Number(b.paid_amount || 0);
      if (b.paid_at && b.paid_at > cur.lastVisit) cur.lastVisit = b.paid_at;
      map.set(b.customer_id, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.totalSpent - a.totalSpent);
  }, [bills, customerMap]);

  const handleExport = () => {
    if (tab === 'daily') {
      downloadCsv(
        `daily-sales-${fromDate}-to-${toDate}.csv`,
        ['Date', 'Bills', 'Gross Collected', 'Refunds', 'Net Sales', 'Tax', 'Discounts'],
        dailyRows.map((r) => [
          r.date,
          r.bills,
          r.gross.toFixed(digits),
          r.refunds.toFixed(digits),
          r.net.toFixed(digits),
          r.tax.toFixed(digits),
          r.discounts.toFixed(digits),
        ]),
      );
    } else if (tab === 'taxes') {
      downloadCsv(
        `taxes-${fromDate}-to-${toDate}.csv`,
        ['Tax Component', 'Rate %', 'Amount'],
        taxRows.map((r) => [r.title, r.rate ?? '', r.taxAmount.toFixed(digits)]),
      );
    } else if (tab === 'refunds') {
      downloadCsv(
        `refunds-${fromDate}-to-${toDate}.csv`,
        ['Date', 'Bill #', 'Method', 'Amount', 'Reason', 'Approved By'],
        refunds.map((r) => [
          r.created_at || '',
          billById.get(r.bill_id)?.bill_number || r.bill_id,
          r.method,
          (Number(r.amount_cents || 0) / minorFactor).toFixed(digits),
          r.reason || '',
          r.approved_by ? staffMap.get(r.approved_by) || r.approved_by : '',
        ]),
      );
    } else {
      downloadCsv(
        `customer-sales-${fromDate}-to-${toDate}.csv`,
        ['Customer', 'Phone', 'Paid Bills', 'Total Spent', 'Last Visit'],
        customerSalesRows.map((r) => [
          r.name,
          r.phone,
          r.billCount,
          r.totalSpent.toFixed(digits),
          r.lastVisit,
        ]),
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">
            {ar ? 'التقارير المالية والضرائب والعملاء' : 'Financial, Tax & Customer Reports'}
          </h1>
          <p className="text-xs text-[var(--muted)] mt-1">
            {ar ? 'عرض تفصيلي وتصدير CSV (قراءة فقط)' : 'Detailed breakdown & CSV export (Read-Only)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
          />
          <span className="text-xs text-[var(--muted)]">→</span>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={() => void loadReports()}
            className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)]"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand)] text-white px-3 py-1.5 text-xs font-medium"
          >
            <Download size={14} />
            <span>{ar ? 'تصدير CSV' : 'Export CSV'}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {(
          [
            ['daily', ar ? 'المبيعات اليومية' : 'Daily Sales'],
            ['taxes', ar ? 'تفاصيل الضرائب' : 'Tax Breakdown'],
            ['refunds', ar ? 'سجل المرتجعات' : 'Refunds Log'],
            ['customers', ar ? 'مبيعات العملاء' : 'Customer Sales'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border ${
              tab === k
                ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                : 'bg-[var(--surface)] border-[var(--border)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        {tab === 'daily' && (
          <table className="w-full text-xs">
            <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
              <tr>
                <th className="text-start px-4 py-3">{ar ? 'تاريخ العمل' : 'Business Date'}</th>
                <th className="text-start px-4 py-3">{ar ? 'الفواتير' : 'Bills'}</th>
                <th className="text-start px-4 py-3">{ar ? 'إجمالي التحصيل' : 'Gross'}</th>
                <th className="text-start px-4 py-3">{ar ? 'المرتجعات' : 'Refunds'}</th>
                <th className="text-start px-4 py-3">{ar ? 'صافي المبيعات' : 'Net Sales'}</th>
                <th className="text-start px-4 py-3">{ar ? 'الضريبة' : 'Tax'}</th>
                <th className="text-start px-4 py-3">{ar ? 'الخصومات' : 'Discounts'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {dailyRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-[var(--muted)]">
                    {ar ? 'لا توجد بيانات مبيعات.' : 'No sales rows.'}
                  </td>
                </tr>
              ) : (
                dailyRows.map((r) => (
                  <tr key={r.date}>
                    <td className="px-4 py-3 font-mono font-semibold">{r.date}</td>
                    <td className="px-4 py-3">{r.bills}</td>
                    <td className="px-4 py-3">{formatCurrency(r.gross, currency, digits, lang)}</td>
                    <td className="px-4 py-3 text-red-700">{formatCurrency(r.refunds, currency, digits, lang)}</td>
                    <td className="px-4 py-3 font-bold">{formatCurrency(r.net, currency, digits, lang)}</td>
                    <td className="px-4 py-3">{formatCurrency(r.tax, currency, digits, lang)}</td>
                    <td className="px-4 py-3">{formatCurrency(r.discounts, currency, digits, lang)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {tab === 'taxes' && (
          <table className="w-full text-xs">
            <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
              <tr>
                <th className="text-start px-4 py-3">{ar ? 'نوع الضريبة' : 'Tax Component'}</th>
                <th className="text-start px-4 py-3">{ar ? 'النسبة' : 'Rate'}</th>
                <th className="text-start px-4 py-3">{ar ? 'إجمالي الضريبة' : 'Total Tax'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {taxRows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-[var(--muted)]">
                    {ar ? 'لا توجد ضرائب مسجلة.' : 'No tax rows.'}
                  </td>
                </tr>
              ) : (
                taxRows.map((r, i) => (
                  <tr key={i}>
                    <td className="px-4 py-3 font-medium">{r.title}</td>
                    <td className="px-4 py-3">{r.rate !== null ? `${r.rate}%` : '—'}</td>
                    <td className="px-4 py-3 font-bold">{formatCurrency(r.taxAmount, currency, digits, lang)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {tab === 'refunds' && (
          <table className="w-full text-xs">
            <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
              <tr>
                <th className="text-start px-4 py-3">{ar ? 'التاريخ' : 'Date'}</th>
                <th className="text-start px-4 py-3">{ar ? 'الفاتورة' : 'Bill #'}</th>
                <th className="text-start px-4 py-3">{ar ? 'الطريقة' : 'Method'}</th>
                <th className="text-start px-4 py-3">{ar ? 'المبلغ' : 'Amount'}</th>
                <th className="text-start px-4 py-3">{ar ? 'السبب' : 'Reason'}</th>
                <th className="text-start px-4 py-3">{ar ? 'المعتمد من' : 'Approved By'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {refunds.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-[var(--muted)]">
                    {ar ? 'لا توجد مرتجعات.' : 'No refunds.'}
                  </td>
                </tr>
              ) : (
                refunds.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3">{formatDateTime(r.created_at, tz, lang)}</td>
                    <td className="px-4 py-3 font-mono">{billById.get(r.bill_id)?.bill_number || r.bill_id}</td>
                    <td className="px-4 py-3 capitalize">{r.method}</td>
                    <td className="px-4 py-3 font-bold text-red-700">
                      -{formatCurrency(Number(r.amount_cents || 0) / minorFactor, currency, digits, lang)}
                    </td>
                    <td className="px-4 py-3">{r.reason || '—'}</td>
                    <td className="px-4 py-3">{r.approved_by ? staffMap.get(r.approved_by) || r.approved_by : '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {tab === 'customers' && (
          <table className="w-full text-xs">
            <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
              <tr>
                <th className="text-start px-4 py-3">{ar ? 'العميل' : 'Customer'}</th>
                <th className="text-start px-4 py-3">{ar ? 'رقم الهاتف' : 'Phone'}</th>
                <th className="text-start px-4 py-3">{ar ? 'عدد الفواتير' : 'Paid Bills'}</th>
                <th className="text-start px-4 py-3">{ar ? 'إجمالي الإنفاق' : 'Total Spent'}</th>
                <th className="text-start px-4 py-3">{ar ? 'آخر زيارة' : 'Last Visit'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {customerSalesRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-[var(--muted)]">
                    {ar ? 'لا توجد فواتير مرتبطة بعملاء في هذه الفترة.' : 'No customer-linked bills in this period.'}
                  </td>
                </tr>
              ) : (
                customerSalesRows.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-medium">{c.name}</td>
                    <td className="px-4 py-3 font-mono" dir="ltr">{c.phone}</td>
                    <td className="px-4 py-3">{c.billCount}</td>
                    <td className="px-4 py-3 font-bold">{formatCurrency(c.totalSpent, currency, digits, lang)}</td>
                    <td className="px-4 py-3 text-[var(--muted)]">{formatDateTime(c.lastVisit, tz, lang)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
