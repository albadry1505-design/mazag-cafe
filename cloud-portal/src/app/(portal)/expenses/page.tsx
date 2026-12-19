'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { usePortal } from '@/components/PortalContext';
import { useLang } from '@/lib/i18n';
import { currentBusinessDate, shiftBusinessDate } from '@/lib/business-date';
import { downloadCsv, formatCurrency, minorFactorForDigits } from '@/lib/format';
import type { ExpensePaymentRow, ExpenseRow, StaffRow } from '@/lib/types';

export default function ExpensesPage() {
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
  const [fromDate, setFromDate] = useState(() => shiftBusinessDate(today, -29));
  const [toDate, setToDate] = useState(() => today);
  const [catFilter, setCatFilter] = useState('all');
  const [loading, setLoading] = useState(true);

  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [payments, setPayments] = useState<ExpensePaymentRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);

  const loadExpenses = useCallback(async () => {
    if (!activeStore) return;
    const storeId = activeStore.id;
    const from = fromDate <= toDate ? fromDate : toDate;
    const to = toDate >= fromDate ? toDate : fromDate;

    const [expRes, payRes, staffRes] = await Promise.all([
      fetchAllRows<ExpenseRow>((from, to) =>
        supabase
          .from('pos_expenses')
          .select('*')
          .eq('store_id', storeId)
          .gte('incurred_on', fromDate <= toDate ? fromDate : toDate)
          .lte('incurred_on', toDate >= fromDate ? toDate : fromDate)
          .order('incurred_on', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      ),
      fetchAllRows<ExpensePaymentRow>((from, to) =>
        supabase
          .from('pos_expense_payments')
          .select('*')
          .eq('store_id', storeId)
          .gte('business_date', from)
          .lte('business_date', to)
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

    setExpenses(expRes.data);
    setPayments(payRes.data);
    setStaff(staffRes.data);
    setLoading(false);
  }, [activeStore, fromDate, toDate, supabase]);

  useEffect(() => {
    setLoading(true);
    void loadExpenses();
  }, [loadExpenses]);

  const staffMap = useMemo(() => new Map(staff.map((s) => [s.id, s.name])), [staff]);

  const categories = useMemo(
    () => Array.from(new Set(expenses.map((e) => e.category_name))).sort(),
    [expenses],
  );

  const visibleExpenses = useMemo(
    () => expenses.filter((e) => catFilter === 'all' || e.category_name === catFilter),
    [expenses, catFilter],
  );

  const paidByExpenseId = useMemo(() => {
    const map = new Map<string, number>();
    const reversedIds = new Set(payments.map((p) => p.reversal_of).filter(Boolean));
    for (const p of payments) {
      if (p.reversal_of || reversedIds.has(p.id)) continue;
      map.set(p.expense_id, (map.get(p.expense_id) ?? 0) + Number(p.amount_minor || 0) / minorFactor);
    }
    return map;
  }, [payments, minorFactor]);

  const totals = useMemo(() => {
    let activeTotal = 0;
    let voidedTotal = 0;
    let paidTotal = 0;
    for (const e of visibleExpenses) {
      const amt = Number(e.amount_minor || 0) / minorFactor;
      if (e.voided_at) voidedTotal += amt;
      else {
        activeTotal += amt;
        paidTotal += paidByExpenseId.get(e.id) ?? 0;
      }
    }
    return { activeTotal, voidedTotal, paidTotal };
  }, [visibleExpenses, paidByExpenseId, minorFactor]);

  const exportCsv = () => {
    downloadCsv(
      `expenses-${fromDate}-to-${toDate}.csv`,
      ['Date', 'Category', 'Description', 'Payee', 'Amount', 'Paid', 'Status', 'Created By'],
      visibleExpenses.map((e) => [
        e.incurred_on,
        e.category_name,
        e.description,
        e.payee || '',
        (Number(e.amount_minor || 0) / minorFactor).toFixed(digits),
        (paidByExpenseId.get(e.id) ?? 0).toFixed(digits),
        e.voided_at ? 'Voided' : 'Active',
        e.created_by ? staffMap.get(e.created_by) || e.created_by : '',
      ]),
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{ar ? 'تقرير المصروفات' : 'Expenses Report'}</h1>
          <p className="text-xs text-[var(--muted)] mt-1">
            {ar ? 'متابعة المصروفات والمدفوعات والفئات (قراءة فقط)' : 'Incurred expenses, payments & categories (Read-Only)'}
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
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
          >
            <option value="all">{ar ? 'كل الفئات' : 'All Categories'}</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void loadExpenses()}
            className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)]"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand)] text-white px-3 py-1.5 text-xs font-medium"
          >
            <Download size={14} />
            <span>{ar ? 'تصدير CSV' : 'Export CSV'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="text-[var(--muted)]">{ar ? 'إجمالي المصروفات النشطة' : 'Total Active Expenses'}</p>
          <p className="text-xl font-bold mt-1">{formatCurrency(totals.activeTotal, currency, digits, lang)}</p>
        </div>
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="text-[var(--muted)]">{ar ? 'المدفوع فعلياً' : 'Paid Amount'}</p>
          <p className="text-xl font-bold mt-1 text-emerald-700">{formatCurrency(totals.paidTotal, currency, digits, lang)}</p>
        </div>
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="text-[var(--muted)]">{ar ? 'المصروفات الملغاة' : 'Voided Expenses'}</p>
          <p className="text-xl font-bold mt-1 text-red-700">{formatCurrency(totals.voidedTotal, currency, digits, lang)}</p>
        </div>
      </div>

      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
            <tr>
              <th className="text-start px-4 py-3">{ar ? 'التاريخ' : 'Date'}</th>
              <th className="text-start px-4 py-3">{ar ? 'الفئة' : 'Category'}</th>
              <th className="text-start px-4 py-3">{ar ? 'الوصف' : 'Description'}</th>
              <th className="text-start px-4 py-3">{ar ? 'المستفيد' : 'Payee'}</th>
              <th className="text-start px-4 py-3">{ar ? 'المبلغ' : 'Amount'}</th>
              <th className="text-start px-4 py-3">{ar ? 'المدفوع' : 'Paid'}</th>
              <th className="text-start px-4 py-3">{ar ? 'الحالة' : 'Status'}</th>
              <th className="text-start px-4 py-3">{ar ? 'بواسطة' : 'By'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {visibleExpenses.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-[var(--muted)]">
                  {ar ? 'لا توجد مصروفات في هذه الفترة.' : 'No expenses in this range.'}
                </td>
              </tr>
            ) : (
              visibleExpenses.map((e) => {
                const amt = Number(e.amount_minor || 0) / minorFactor;
                const paid = paidByExpenseId.get(e.id) ?? 0;
                return (
                  <tr key={e.id} className={e.voided_at ? 'opacity-60' : ''}>
                    <td className="px-4 py-3 font-mono">{e.incurred_on}</td>
                    <td className="px-4 py-3">{e.category_name}</td>
                    <td className="px-4 py-3 font-medium">{e.description}</td>
                    <td className="px-4 py-3">{e.payee || '—'}</td>
                    <td className="px-4 py-3 font-bold">{formatCurrency(amt, currency, digits, lang)}</td>
                    <td className="px-4 py-3">{formatCurrency(paid, currency, digits, lang)}</td>
                    <td className="px-4 py-3">
                      {e.voided_at ? (
                        <span className="rounded-full bg-red-100 text-red-800 px-2 py-0.5 font-semibold">
                          {ar ? 'ملغى' : 'Voided'}
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 font-semibold">
                          {ar ? 'نشط' : 'Active'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">{e.created_by ? staffMap.get(e.created_by) || e.created_by : '—'}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
