'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  ClipboardList,
  LayoutGrid,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
  TrendingUp,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { usePortal } from '@/components/PortalContext';
import { useLang } from '@/lib/i18n';
import {
  currentBusinessDate,
  localHourOf,
  rangeBoundsUtc,
  shiftBusinessDate,
} from '@/lib/business-date';
import {
  formatCurrency,
  formatDateTime,
  minorFactorForDigits,
  parsePaymentDetails,
} from '@/lib/format';
import type {
  BillRow,
  CategoryRow,
  ExpenseRow,
  OrderItemRow,
  OrderRow,
  ProductRow,
  RefundRow,
  StaffRow,
} from '@/lib/types';

type Preset = 'today' | 'yesterday' | 'last7' | 'last30' | 'custom';

export default function DashboardPage() {
  const supabase = useMemo(() => createClient(), []);
  const { activeStore } = usePortal();
  const { lang } = useLang();
  const ar = lang === 'ar';

  const tz = activeStore?.timezone || 'Africa/Cairo';
  const dayStart = activeStore?.business_day_start_time || '00:00';
  const currency = activeStore?.currency || 'EGP';
  const digits = activeStore?.currency_fraction_digits ?? 2;
  const minorFactor = minorFactorForDigits(digits);

  const todayDate = useMemo(() => currentBusinessDate(tz, dayStart), [tz, dayStart]);
  const [preset, setPreset] = useState<Preset>('today');
  const [customFrom, setCustomFrom] = useState(todayDate);
  const [customTo, setCustomTo] = useState(todayDate);

  const { fromDate, toDate } = useMemo(() => {
    if (preset === 'today') return { fromDate: todayDate, toDate: todayDate };
    if (preset === 'yesterday') {
      const y = shiftBusinessDate(todayDate, -1);
      return { fromDate: y, toDate: y };
    }
    if (preset === 'last7') {
      return { fromDate: shiftBusinessDate(todayDate, -6), toDate: todayDate };
    }
    if (preset === 'last30') {
      return { fromDate: shiftBusinessDate(todayDate, -29), toDate: todayDate };
    }
    return {
      fromDate: customFrom <= customTo ? customFrom : customTo,
      toDate: customTo >= customFrom ? customTo : customFrom,
    };
  }, [preset, todayDate, customFrom, customTo]);

  const [loading, setLoading] = useState(true);
  const [bills, setBills] = useState<BillRow[]>([]);
  const [refunds, setRefunds] = useState<RefundRow[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [activeOrdersCount, setActiveOrdersCount] = useState(0);
  const [occupiedTablesCount, setOccupiedTablesCount] = useState(0);
  const [items, setItems] = useState<OrderItemRow[]>([]);
  const [cancelledOrderIds, setCancelledOrderIds] = useState<Set<number>>(new Set());
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);

  const loadData = useCallback(async () => {
    if (!activeStore) return;
    const storeId = activeStore.id;
    const [startIso, endIso] = rangeBoundsUtc(fromDate, toDate, tz, dayStart);

    const [
      billsRes,
      refundsRes,
      expensesRes,
      activeOrdersRes,
      occupiedTablesRes,
      productsRes,
      categoriesRes,
      staffRes,
      ordersInRangeRes,
    ] = await Promise.all([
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
      fetchAllRows<ExpenseRow>((from, to) =>
        supabase
          .from('pos_expenses')
          .select('*')
          .eq('store_id', storeId)
          .is('voided_at', null)
          .gte('incurred_on', fromDate)
          .lte('incurred_on', toDate)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      supabase
        .from('pos_orders')
        .select('id', { count: 'exact', head: true })
        .eq('store_id', storeId)
        .eq('release_status', 'released')
        .in('status', ['pending', 'preparing', 'ready', 'served']),
      supabase
        .from('pos_tables')
        .select('id', { count: 'exact', head: true })
        .eq('store_id', storeId)
        .eq('is_active', true)
        .eq('status', 'occupied'),
      fetchAllRows<ProductRow>((from, to) =>
        supabase
          .from('pos_products')
          .select('store_id,id,category_id,name,price,cost,sku,is_active,deleted_at')
          .eq('store_id', storeId)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<CategoryRow>((from, to) =>
        supabase
          .from('pos_categories')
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
      fetchAllRows<Pick<OrderRow, 'id' | 'status'>>((from, to) =>
        supabase
          .from('pos_orders')
          .select('id,status')
          .eq('store_id', storeId)
          .neq('status', 'cancelled')
          .gte('created_at', startIso)
          .lt('created_at', endIso)
          .order('id', { ascending: true })
          .range(from, to),
      ),
    ]);

    const billRows = billsRes.data;
    setBills(billRows);
    setRefunds(refundsRes.data);
    setExpenses(expensesRes.data);
    setActiveOrdersCount(activeOrdersRes.count ?? 0);
    setOccupiedTablesCount(occupiedTablesRes.count ?? 0);
    setProducts(productsRes.data);
    setCategories(categoriesRes.data);
    setStaff(staffRes.data);

    const billOrderIds = Array.from(new Set(billRows.map((b) => b.order_id)));
    const nextCancelledOrderIds = new Set<number>();
    if (billOrderIds.length > 0) {
      for (let i = 0; i < billOrderIds.length; i += 200) {
        const chunk = billOrderIds.slice(i, i + 200);
        const { data: cancelledOrders } = await fetchAllRows<Pick<OrderRow, 'id'>>((from, to) =>
          supabase
            .from('pos_orders')
            .select('id')
            .eq('store_id', storeId)
            .in('id', chunk)
            .eq('status', 'cancelled')
            .order('id', { ascending: true })
            .range(from, to),
        );
        for (const o of cancelledOrders) {
          nextCancelledOrderIds.add(o.id);
        }
      }
    }
    setCancelledOrderIds(nextCancelledOrderIds);

    const orderIds = Array.from(
      new Set([
        ...billOrderIds,
        ...ordersInRangeRes.data.map((o) => o.id),
      ]),
    );
    if (orderIds.length > 0) {
      const collectedItems: OrderItemRow[] = [];
      for (let i = 0; i < orderIds.length; i += 200) {
        const chunk = orderIds.slice(i, i + 200);
        const { data: itemRows } = await fetchAllRows<OrderItemRow>((from, to) =>
          supabase
            .from('pos_order_items')
            .select('*')
            .eq('store_id', storeId)
            .in('order_id', chunk)
            .order('id', { ascending: true })
            .range(from, to),
        );
        collectedItems.push(...itemRows);
      }
      setItems(collectedItems);
    } else {
      setItems([]);
    }

    setLoading(false);
  }, [activeStore, fromDate, toDate, tz, dayStart, supabase]);

  useEffect(() => {
    setLoading(true);
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!activeStore) return;
    const channel = supabase
      .channel(`dashboard-${activeStore.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_bills', filter: `store_id=eq.${activeStore.id}` },
        () => void loadData(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_orders', filter: `store_id=eq.${activeStore.id}` },
        () => void loadData(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_refunds', filter: `store_id=eq.${activeStore.id}` },
        () => void loadData(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_tables', filter: `store_id=eq.${activeStore.id}` },
        () => void loadData(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_expenses', filter: `store_id=eq.${activeStore.id}` },
        () => void loadData(),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeStore, loadData, supabase]);

  const metrics = useMemo(() => {
    const grossCollected = bills.reduce((sum, b) => sum + Number(b.paid_amount || 0), 0);
    const totalRefunds = refunds.reduce(
      (sum, r) => sum + Number(r.amount_cents || 0) / minorFactor,
      0,
    );
    const netSales = grossCollected - totalRefunds;
    const totalExpenses = expenses.reduce(
      (sum, e) => sum + Number(e.amount_minor || 0) / minorFactor,
      0,
    );
    const netOperating = netSales - totalExpenses;
    const billCount = bills.length;
    const avgTicket = billCount > 0 ? netSales / billCount : 0;

    // Payment method breakdown (gross collected minus refunds per method)
    const payMap = new Map<string, { amount: number; count: number }>();
    for (const bill of bills) {
      const lines = parsePaymentDetails(bill.payment_details);
      if (lines.length === 0) {
        const cur = payMap.get('cash') ?? { amount: 0, count: 0 };
        cur.amount += Number(bill.paid_amount || 0);
        cur.count += 1;
        payMap.set('cash', cur);
      } else {
        for (const l of lines) {
          const key = l.method.trim().toLowerCase();
          const cur = payMap.get(key) ?? { amount: 0, count: 0 };
          cur.amount += l.amount;
          cur.count += 1;
          payMap.set(key, cur);
        }
      }
    }
    for (const ref of refunds) {
      const key = (ref.method || 'cash').trim().toLowerCase();
      const cur = payMap.get(key) ?? { amount: 0, count: 0 };
      cur.amount -= Number(ref.amount_cents || 0) / minorFactor;
      payMap.set(key, cur);
    }
    const paymentMix = Array.from(payMap.entries())
      .map(([method, v]) => ({ method, ...v }))
      .sort((a, b) => b.amount - a.amount);

    // Hourly sales (24 slots)
    const hours = Array.from({ length: 24 }, (_, h) => ({
      hour: `${String(h).padStart(2, '0')}:00`,
      sales: 0,
      bills: 0,
    }));
    for (const bill of bills) {
      if (!bill.paid_at) continue;
      const h = localHourOf(bill.paid_at, tz);
      hours[h].sales += Number(bill.paid_amount || 0);
      hours[h].bills += 1;
    }
    for (const ref of refunds) {
      if (!ref.created_at) continue;
      const h = localHourOf(ref.created_at, tz);
      hours[h].sales -= Number(ref.amount_cents || 0) / minorFactor;
    }

    // Active non-cancelled items belonging to paid bills in range
    const paidOrderIds = new Set(bills.map((b) => b.order_id));
    const productById = new Map(products.map((p) => [p.id, p]));
    const categoryById = new Map(categories.map((c) => [c.id, c]));

    const itemMap = new Map<string, { name: string; qty: number; revenue: number }>();
    const catMap = new Map<string, { name: string; qty: number; revenue: number }>();
    const priceExceptions: OrderItemRow[] = [];

    for (const item of items) {
      if (
        cancelledOrderIds.has(item.order_id) ||
        item.voided_at ||
        ['cancelled', 'voided', 'void_adjustment', 'refunded'].includes(item.status || '')
      ) {
        continue;
      }
      if (item.price_overridden) priceExceptions.push(item);
      if (!paidOrderIds.has(item.order_id)) continue;

      const pKey = item.product_id || item.product_name;
      const prev = itemMap.get(pKey) ?? { name: item.product_name, qty: 0, revenue: 0 };
      prev.qty += Number(item.quantity || 0);
      prev.revenue += Number(item.total || 0);
      itemMap.set(pKey, prev);

      const prod = item.product_id ? productById.get(item.product_id) : undefined;
      const cat = prod?.category_id ? categoryById.get(prod.category_id) : undefined;
      const catName = cat?.name || (ar ? 'غير مصنف' : 'Uncategorized');
      const prevCat = catMap.get(catName) ?? { name: catName, qty: 0, revenue: 0 };
      prevCat.qty += Number(item.quantity || 0);
      prevCat.revenue += Number(item.total || 0);
      catMap.set(catName, prevCat);
    }

    const topProducts = Array.from(itemMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10);
    const categoryMix = Array.from(catMap.values()).sort((a, b) => b.revenue - a.revenue);

    return {
      grossCollected,
      totalRefunds,
      netSales,
      totalExpenses,
      netOperating,
      billCount,
      avgTicket,
      paymentMix,
      hours,
      topProducts,
      categoryMix,
      priceExceptions: priceExceptions.slice(0, 10),
    };
  }, [bills, refunds, expenses, items, cancelledOrderIds, products, categories, minorFactor, tz, ar]);

  const staffMap = useMemo(() => new Map(staff.map((s) => [s.id, s.name])), [staff]);
  const maxHourly = Math.max(1, ...metrics.hours.map((h) => h.sales));
  const maxPay = Math.max(1, ...metrics.paymentMix.map((p) => p.amount));

  return (
    <div className="space-y-6">
      {/* Header & Date Presets */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">
            {ar ? 'ملخص التشغيل والمبيعات' : 'Operations & Sales Overview'}
          </h1>
          <p className="text-xs text-[var(--muted)] mt-1">
            {ar ? `الفترة: ${fromDate} إلى ${toDate} (${tz})` : `Range: ${fromDate} to ${toDate} (${tz})`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['today', ar ? 'اليوم' : 'Today'],
              ['yesterday', ar ? 'أمس' : 'Yesterday'],
              ['last7', ar ? 'آخر 7 أيام' : 'Last 7 Days'],
              ['last30', ar ? 'آخر 30 يوماً' : 'Last 30 Days'],
              ['custom', ar ? 'فترة مخصصة' : 'Custom'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPreset(key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                preset === key
                  ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                  : 'bg-[var(--surface)] border-[var(--border)] hover:bg-[var(--surface-muted)]'
              }`}
            >
              {label}
            </button>
          ))}

          {preset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs"
              />
              <span className="text-xs text-[var(--muted)]">→</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => void loadData()}
            className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)]"
            title={ar ? 'تحديث' : 'Refresh'}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <KpiCard
          title={ar ? 'صافي المبيعات' : 'Net Sales'}
          value={formatCurrency(metrics.netSales, currency, digits, lang)}
          sub={`${metrics.billCount} ${ar ? 'فاتورة مدفوعة' : 'paid bills'}`}
          icon={<TrendingUp size={18} className="text-emerald-600" />}
        />
        <KpiCard
          title={ar ? 'إجمالي التحصيل / المرتجعات' : 'Gross / Refunds'}
          value={formatCurrency(metrics.grossCollected, currency, digits, lang)}
          sub={`${ar ? 'مرتجع:' : 'Refunds:'} ${formatCurrency(metrics.totalRefunds, currency, digits, lang)}`}
          icon={<Banknote size={18} className="text-blue-600" />}
        />
        <KpiCard
          title={ar ? 'الطلبات النشطة الآن' : 'Active Orders Now'}
          value={String(activeOrdersCount)}
          sub={`${ar ? 'متوسط الفاتورة:' : 'Avg Ticket:'} ${formatCurrency(metrics.avgTicket, currency, digits, lang)}`}
          icon={<ClipboardList size={18} className="text-amber-600" />}
        />
        <KpiCard
          title={ar ? 'الطاولات المشغولة الآن' : 'Occupied Tables Now'}
          value={String(occupiedTablesCount)}
          sub={`${ar ? 'المصروفات:' : 'Expenses:'} ${formatCurrency(metrics.totalExpenses, currency, digits, lang)}`}
          icon={<LayoutGrid size={18} className="text-purple-600" />}
        />
      </div>

      {/* Net Operating Summary Strip */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-sm">
        <div className="flex items-center gap-2">
          <Receipt size={16} className="text-[var(--brand)]" />
          <span className="font-medium">
            {ar ? 'صافي التشغيل (صافي المبيعات − المصروفات):' : 'Net Operating (Net Sales − Expenses):'}
          </span>
        </div>
        <span
          className={`font-bold text-base ${
            metrics.netOperating >= 0 ? 'text-emerald-700' : 'text-red-700'
          }`}
        >
          {formatCurrency(metrics.netOperating, currency, digits, lang)}
        </span>
      </div>

      {/* Charts Row: Payment Mix & Hourly Sales */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
          <h2 className="font-semibold text-sm">
            {ar ? 'توزيع طرق الدفع' : 'Payment Method Breakdown'}
          </h2>
          {metrics.paymentMix.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{ar ? 'لا توجد دفعات في هذه الفترة.' : 'No payments in this period.'}</p>
          ) : (
            <div className="space-y-3">
              {metrics.paymentMix.map((row) => (
                <div key={row.method} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium capitalize">{row.method}</span>
                    <span>
                      {formatCurrency(row.amount, currency, digits, lang)} ({row.count})
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[var(--surface-muted)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--brand)] rounded-full"
                      style={{ width: `${Math.max(4, (row.amount / maxPay) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
          <h2 className="font-semibold text-sm">
            {ar ? 'المبيعات بالساعة' : 'Hourly Sales'}
          </h2>
          <div className="h-44 flex items-end gap-1 pt-4">
            {metrics.hours.map((slot) => {
              const pct = slot.sales > 0 ? Math.max(6, (slot.sales / maxHourly) * 100) : 2;
              return (
                <div
                  key={slot.hour}
                  className="flex-1 flex flex-col items-center gap-1 group"
                  title={`${slot.hour} — ${formatCurrency(slot.sales, currency, digits, lang)} (${slot.bills})`}
                >
                  <div className="w-full h-32 flex items-end">
                    <div
                      className={`w-full rounded-t transition-all ${
                        slot.sales > 0 ? 'bg-[var(--brand)]/85 group-hover:bg-[var(--brand)]' : 'bg-[var(--surface-muted)]'
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  </div>
                  <span className="text-[9px] text-[var(--muted)]">
                    {slot.hour.slice(0, 2)}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Top Products & Categories */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShoppingBag size={16} className="text-[var(--brand)]" />
            <h2 className="font-semibold text-sm">
              {ar ? 'أكثر الأصناف مبيعاً' : 'Top Selling Items'}
            </h2>
          </div>
          {metrics.topProducts.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{ar ? 'لا توجد مبيعات أصناف.' : 'No item sales.'}</p>
          ) : (
            <div className="divide-y divide-[var(--border)] text-xs">
              {metrics.topProducts.map((p, idx) => (
                <div key={p.name + idx} className="py-2 flex items-center justify-between gap-2">
                  <span className="font-medium truncate">
                    {idx + 1}. {p.name}
                  </span>
                  <span className="shrink-0 text-[var(--muted)]">
                    {p.qty} × ·{' '}
                    <strong className="text-[var(--text)]">
                      {formatCurrency(p.revenue, currency, digits, lang)}
                    </strong>
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
          <h2 className="font-semibold text-sm">
            {ar ? 'المبيعات حسب الفئة' : 'Sales by Category'}
          </h2>
          {metrics.categoryMix.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{ar ? 'لا توجد بيانات.' : 'No category data.'}</p>
          ) : (
            <div className="divide-y divide-[var(--border)] text-xs">
              {metrics.categoryMix.map((c) => (
                <div key={c.name} className="py-2 flex items-center justify-between gap-2">
                  <span className="font-medium">{c.name}</span>
                  <span>
                    {c.qty} {ar ? 'قطعة' : 'items'} ·{' '}
                    <strong>{formatCurrency(c.revenue, currency, digits, lang)}</strong>
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Price Exceptions & Recent Refunds */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="text-amber-600" />
            <h2 className="font-semibold text-sm">
              {ar ? 'تعديلات الأسعار اليدوية (Price Overrides)' : 'Price Override Exceptions'}
            </h2>
          </div>
          {metrics.priceExceptions.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{ar ? 'لا توجد تعديلات أسعار في هذه الفترة.' : 'No price overrides in this period.'}</p>
          ) : (
            <div className="divide-y divide-[var(--border)] text-xs">
              {metrics.priceExceptions.map((ex) => (
                <div key={ex.id} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{ex.product_name}</p>
                    <p className="text-[11px] text-[var(--muted)]">
                      {ex.price_override_reason || '—'} ·{' '}
                      {ex.price_overridden_by ? staffMap.get(ex.price_overridden_by) || ex.price_overridden_by : '—'}
                    </p>
                  </div>
                  <div className="text-end shrink-0">
                    <span className="line-through text-[var(--muted)] me-1.5">
                      {formatCurrency(Number(ex.original_unit_price || 0), currency, digits, lang)}
                    </span>
                    <span className="font-bold text-amber-700">
                      {formatCurrency(Number(ex.unit_price || 0), currency, digits, lang)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <RotateCcw size={16} className="text-red-600" />
            <h2 className="font-semibold text-sm">
              {ar ? 'أحدث المرتجعات' : 'Recent Refunds'}
            </h2>
          </div>
          {refunds.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{ar ? 'لا توجد مرتجعات في هذه الفترة.' : 'No refunds in this period.'}</p>
          ) : (
            <div className="divide-y divide-[var(--border)] text-xs">
              {refunds.slice(0, 10).map((r) => (
                <div key={r.id} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">
                      {r.method} · {r.reason || (ar ? 'بدون سبب مسجل' : 'No reason')}
                    </p>
                    <p className="text-[11px] text-[var(--muted)]">
                      {formatDateTime(r.created_at, tz, lang)} ·{' '}
                      {r.approved_by ? staffMap.get(r.approved_by) || r.approved_by : '—'}
                    </p>
                  </div>
                  <span className="font-bold text-red-700 shrink-0">
                    -{formatCurrency(Number(r.amount_cents || 0) / minorFactor, currency, digits, lang)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function KpiCard({
  title,
  value,
  sub,
  icon,
}: {
  title: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2 shadow-xs">
      <div className="flex items-center justify-between">
        <span className="text-xs text-[var(--muted)] font-medium">{title}</span>
        {icon}
      </div>
      <p className="text-xl font-bold tracking-tight">{value}</p>
      <p className="text-[11px] text-[var(--muted)]">{sub}</p>
    </div>
  );
}
