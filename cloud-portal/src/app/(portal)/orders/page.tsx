'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { usePortal } from '@/components/PortalContext';
import { useLang } from '@/lib/i18n';
import { formatCurrency, formatDateTime, minorFactorForDigits, parsePaymentDetails } from '@/lib/format';
import type {
  BillRow,
  CustomerRow,
  OrderAuditRow,
  OrderItemRow,
  OrderRow,
  RefundRow,
  StaffRow,
  TableRow,
} from '@/lib/types';

type Tab = 'active' | 'unpaid' | 'completed' | 'cancelled' | 'all';

export default function OrdersPage() {
  const supabase = useMemo(() => createClient(), []);
  const { activeStore } = usePortal();
  const { lang } = useLang();
  const ar = lang === 'ar';

  const currency = activeStore?.currency || 'EGP';
  const digits = activeStore?.currency_fraction_digits ?? 2;
  const minorFactor = minorFactorForDigits(digits);
  const tz = activeStore?.timezone || 'Africa/Cairo';

  const [tab, setTab] = useState<Tab>('active');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [bills, setBills] = useState<BillRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [tables, setTables] = useState<TableRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);

  const [selectedOrder, setSelectedOrder] = useState<OrderRow | null>(null);
  const [drawerItems, setDrawerItems] = useState<OrderItemRow[]>([]);
  const [drawerRefunds, setDrawerRefunds] = useState<RefundRow[]>([]);
  const [drawerAudit, setDrawerAudit] = useState<OrderAuditRow[]>([]);

  const loadOrders = useCallback(async () => {
    if (!activeStore) return;
    const storeId = activeStore.id;
    const [ordersRes, billsRes, customersRes, tablesRes, staffRes] = await Promise.all([
      supabase
        .from('pos_orders')
        .select('*')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .limit(300),
      supabase
        .from('pos_bills')
        .select('*')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .limit(400),
      fetchAllRows<CustomerRow>((from, to) =>
        supabase
          .from('pos_customers')
          .select('*')
          .eq('store_id', storeId)
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<TableRow>((from, to) =>
        supabase
          .from('pos_tables')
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

    setOrders((ordersRes.data ?? []) as OrderRow[]);
    setBills((billsRes.data ?? []) as BillRow[]);
    setCustomers(customersRes.data);
    setTables(tablesRes.data);
    setStaff(staffRes.data);
    setLoading(false);
  }, [activeStore, supabase]);

  useEffect(() => {
    setLoading(true);
    void loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    if (!activeStore) return;
    const channel = supabase
      .channel(`orders-live-${activeStore.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_orders', filter: `store_id=eq.${activeStore.id}` },
        () => void loadOrders(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_bills', filter: `store_id=eq.${activeStore.id}` },
        () => void loadOrders(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_order_items', filter: `store_id=eq.${activeStore.id}` },
        () => {
          if (selectedOrder) void openOrderDrawer(selectedOrder);
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeStore, loadOrders, selectedOrder, supabase]);

  const billsByOrder = useMemo(() => {
    const map = new Map<number, BillRow[]>();
    for (const b of bills) {
      const list = map.get(b.order_id) ?? [];
      list.push(b);
      map.set(b.order_id, list);
    }
    return map;
  }, [bills]);

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const tableMap = useMemo(() => new Map(tables.map((t) => [t.id, t])), [tables]);
  const staffMap = useMemo(() => new Map(staff.map((s) => [s.id, s.name])), [staff]);

  const openOrderDrawer = async (order: OrderRow) => {
    setSelectedOrder(order);
    if (!activeStore) return;
    const orderBills = billsByOrder.get(order.id) ?? [];
    const billIds = orderBills.map((b) => b.id);

    const [itemsRes, auditRes, refundsRes] = await Promise.all([
      supabase
        .from('pos_order_items')
        .select('*')
        .eq('store_id', activeStore.id)
        .eq('order_id', order.id)
        .order('id', { ascending: true }),
      supabase
        .from('pos_order_audit_log')
        .select('*')
        .eq('store_id', activeStore.id)
        .eq('order_id', order.id)
        .order('created_at', { ascending: false }),
      billIds.length > 0
        ? supabase
            .from('pos_refunds')
            .select('*')
            .eq('store_id', activeStore.id)
            .in('bill_id', billIds)
        : Promise.resolve({ data: [] }),
    ]);

    setDrawerItems((itemsRes.data ?? []) as OrderItemRow[]);
    setDrawerAudit((auditRes.data ?? []) as OrderAuditRow[]);
    setDrawerRefunds((refundsRes.data ?? []) as RefundRow[]);
  };

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (tab === 'active' && !['pending', 'preparing', 'ready', 'served'].includes(o.status)) {
        return false;
      }
      if (tab === 'completed' && o.status !== 'completed') return false;
      if (tab === 'cancelled' && o.status !== 'cancelled') return false;
      if (tab === 'unpaid') {
        if (o.status === 'cancelled') return false;
        const orderBills = billsByOrder.get(o.id) ?? [];
        const unpaid = orderBills.length === 0 || orderBills.some((b) => b.payment_status !== 'paid');
        if (!unpaid) return false;
      }
      if (typeFilter !== 'all' && o.type !== typeFilter) return false;
      if (q) {
        const cust = o.customer_id ? customerMap.get(o.customer_id) : undefined;
        const hit =
          o.order_number.toLowerCase().includes(q) ||
          (cust?.name || '').toLowerCase().includes(q) ||
          (cust?.phone || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [orders, tab, typeFilter, search, billsByOrder, customerMap]);

  const selectedBills = selectedOrder ? billsByOrder.get(selectedOrder.id) ?? [] : [];
  const selectedCustomer = selectedOrder?.customer_id
    ? customerMap.get(selectedOrder.customer_id)
    : undefined;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">
            {ar ? 'الطلبات والفواتير (لحظي وتاريخي)' : 'Orders & Bills (Live & Historical)'}
          </h1>
          <p className="text-xs text-[var(--muted)] mt-1">
            {ar ? `عرض أحدث ${orders.length} طلب` : `Showing latest ${orders.length} orders`}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadOrders()}
          className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)]"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['active', ar ? 'نشطة' : 'Active'],
              ['unpaid', ar ? 'غير مدفوعة' : 'Unpaid'],
              ['completed', ar ? 'مكتملة' : 'Completed'],
              ['cancelled', ar ? 'ملغاة' : 'Cancelled'],
              ['all', ar ? 'الكل' : 'All'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                tab === k
                  ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                  : 'bg-[var(--surface)] border-[var(--border)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute top-2.5 start-3 text-[var(--muted)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={ar ? 'بحث برقم الطلب أو العميل...' : 'Search order #, customer...'}
              className="ps-8 pe-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs w-56"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
          >
            <option value="all">{ar ? 'كل الأنواع' : 'All Types'}</option>
            <option value="dine_in">{ar ? 'صالة' : 'Dine-In'}</option>
            <option value="takeaway">{ar ? 'تيك أواي' : 'Takeaway'}</option>
            <option value="delivery">{ar ? 'توصيل' : 'Delivery'}</option>
            <option value="online">{ar ? 'أونلاين' : 'Online'}</option>
          </select>
        </div>
      </div>

      {/* Orders Table */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-[var(--surface-muted)] text-[var(--muted)]">
            <tr>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'رقم الطلب' : 'Order #'}</th>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'النوع / الطاولة' : 'Type / Table'}</th>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'العميل' : 'Customer'}</th>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'الكاشير' : 'Staff'}</th>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'الحالة' : 'Status'}</th>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'الدفع' : 'Payment'}</th>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'الإجمالي' : 'Total'}</th>
              <th className="text-start px-4 py-3 font-medium">{ar ? 'التاريخ' : 'Created'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {filteredOrders.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-[var(--muted)]">
                  {ar ? 'لا توجد طلبات مطابقة.' : 'No matching orders.'}
                </td>
              </tr>
            ) : (
              filteredOrders.map((o) => {
                const cust = o.customer_id ? customerMap.get(o.customer_id) : undefined;
                const tbl = o.table_id ? tableMap.get(o.table_id) : undefined;
                const orderBills = billsByOrder.get(o.id) ?? [];
                const paidSum = orderBills.reduce((s, b) => s + Number(b.paid_amount || 0), 0);
                const paymentState =
                  orderBills.length === 0
                    ? ar
                      ? 'بدون فاتورة'
                      : 'Unbilled'
                    : orderBills.every((b) => b.payment_status === 'paid')
                      ? ar
                        ? 'مدفوع'
                        : 'Paid'
                      : ar
                        ? 'جزئي / غير مدفوع'
                        : 'Unpaid';

                return (
                  <tr
                    key={o.id}
                    onClick={() => void openOrderDrawer(o)}
                    className="hover:bg-[var(--surface-muted)]/60 cursor-pointer"
                  >
                    <td className="px-4 py-3 font-mono font-bold">#{o.order_number}</td>
                    <td className="px-4 py-3">
                      {o.type}
                      {tbl ? ` · ${ar ? 'طاولة' : 'T'} ${tbl.number}` : ''}
                    </td>
                    <td className="px-4 py-3">
                      {cust ? (
                        <div>
                          <p className="font-medium">{cust.name}</p>
                          {cust.phone && <p className="text-[10px] text-[var(--muted)]" dir="ltr">{cust.phone}</p>}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3">{o.user_id ? staffMap.get(o.user_id) || '—' : '—'}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-medium">
                        {o.status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span>{paymentState}</span>
                      {paidSum > 0 && (
                        <span className="block text-[10px] text-[var(--muted)]">
                          {formatCurrency(paidSum, currency, digits, lang)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-bold">
                      {formatCurrency(Number(o.total || 0), currency, digits, lang)}
                    </td>
                    <td className="px-4 py-3 text-[var(--muted)]">
                      {formatDateTime(o.created_at, tz, lang)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Read-Only Order Drawer */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="w-full max-w-lg bg-[var(--surface)] h-full overflow-y-auto p-5 space-y-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <div>
                <h2 className="font-bold text-lg font-mono">#{selectedOrder.order_number}</h2>
                <p className="text-xs text-[var(--muted)]">
                  {selectedOrder.type} · {selectedOrder.status} ·{' '}
                  {formatDateTime(selectedOrder.created_at, tz, lang)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="p-1.5 rounded-lg border border-[var(--border)]"
              >
                <X size={16} />
              </button>
            </div>

            {selectedCustomer && (
              <div className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs space-y-1">
                <p className="font-semibold">{selectedCustomer.name}</p>
                {selectedCustomer.phone && <p dir="ltr">{selectedCustomer.phone}</p>}
                {selectedOrder.delivery_address && <p>{selectedOrder.delivery_address}</p>}
              </div>
            )}

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-[var(--muted)]">
                {ar ? 'الأصناف' : 'Items'}
              </h3>
              <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-xl">
                {drawerItems.map((it) => (
                  <div key={it.id} className="p-3 text-xs flex justify-between gap-2">
                    <div>
                      <p className="font-medium">
                        {it.quantity} × {it.product_name}
                      </p>
                      <p className="text-[11px] text-[var(--muted)]">
                        {it.status}
                        {it.price_overridden ? ` · ${ar ? 'تعديل سعر يدوي' : 'Price Override'}` : ''}
                      </p>
                    </div>
                    <span className="font-semibold">
                      {formatCurrency(Number(it.total || 0), currency, digits, lang)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] p-4 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span>{ar ? 'المجموع الفرعي' : 'Subtotal'}</span>
                <span>{formatCurrency(Number(selectedOrder.subtotal || 0), currency, digits, lang)}</span>
              </div>
              <div className="flex justify-between">
                <span>{ar ? 'الخصم' : 'Discount'}</span>
                <span>-{formatCurrency(Number(selectedOrder.discount_amount || 0), currency, digits, lang)}</span>
              </div>
              <div className="flex justify-between">
                <span>{ar ? 'الضريبة' : 'Tax'}</span>
                <span>{formatCurrency(Number(selectedOrder.tax_amount || 0), currency, digits, lang)}</span>
              </div>
              <div className="flex justify-between font-bold text-sm pt-2 border-t border-[var(--border)]">
                <span>{ar ? 'الإجمالي' : 'Total'}</span>
                <span>{formatCurrency(Number(selectedOrder.total || 0), currency, digits, lang)}</span>
              </div>
            </div>

            {selectedBills.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[var(--muted)]">
                  {ar ? 'الفواتير وطرق الدفع' : 'Bills & Payments'}
                </h3>
                {selectedBills.map((b) => {
                  const lines = parsePaymentDetails(b.payment_details);
                  return (
                    <div key={b.id} className="rounded-xl border border-[var(--border)] p-3 text-xs space-y-1">
                      <div className="flex justify-between font-semibold">
                        <span>{b.bill_number} ({b.payment_status})</span>
                        <span>{formatCurrency(Number(b.paid_amount || 0), currency, digits, lang)}</span>
                      </div>
                      {lines.map((l, idx) => (
                        <div key={idx} className="flex justify-between text-[11px] text-[var(--muted)]">
                          <span className="capitalize">{l.method}</span>
                          <span>{formatCurrency(l.amount, currency, digits, lang)}</span>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}

            {drawerRefunds.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-red-700">
                  {ar ? 'المرتجعات' : 'Refunds'}
                </h3>
                {drawerRefunds.map((r) => (
                  <div key={r.id} className="rounded-xl border border-red-200 bg-red-50/50 p-3 text-xs flex justify-between">
                    <span>{r.method} · {r.reason || '—'}</span>
                    <span className="font-bold text-red-700">
                      -{formatCurrency(Number(r.amount_cents || 0) / minorFactor, currency, digits, lang)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {drawerAudit.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[var(--muted)]">
                  {ar ? 'سجل التدقيق (Audit Log)' : 'Order Audit Log'}
                </h3>
                <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-xl text-[11px]">
                  {drawerAudit.map((a) => (
                    <div key={a.id} className="p-2.5 flex justify-between gap-2">
                      <div>
                        <span className="font-semibold">{a.action}</span>
                        <span className="text-[var(--muted)]">
                          {' '}· {a.actor_user_id ? staffMap.get(a.actor_user_id) || a.actor_user_id : '—'}
                        </span>
                      </div>
                      <span className="text-[var(--muted)] shrink-0">
                        {formatDateTime(a.created_at, tz, lang)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
