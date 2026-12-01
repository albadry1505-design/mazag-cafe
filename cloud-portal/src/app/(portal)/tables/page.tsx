'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, RefreshCw, Users, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { usePortal } from '@/components/PortalContext';
import { useLang } from '@/lib/i18n';
import { formatCurrency, formatTimeOnly } from '@/lib/format';
import type { BillRow, CustomerRow, OrderItemRow, OrderRow, TableRow } from '@/lib/types';

export default function TablesPage() {
  const supabase = useMemo(() => createClient(), []);
  const { activeStore } = usePortal();
  const { lang } = useLang();
  const ar = lang === 'ar';

  const currency = activeStore?.currency || 'EGP';
  const digits = activeStore?.currency_fraction_digits ?? 2;
  const tz = activeStore?.timezone || 'Africa/Cairo';

  const [tables, setTables] = useState<TableRow[]>([]);
  const [activeOrders, setActiveOrders] = useState<OrderRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [floorFilter, setFloorFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [selectedTable, setSelectedTable] = useState<TableRow | null>(null);
  const [drawerItems, setDrawerItems] = useState<OrderItemRow[]>([]);
  const [drawerBills, setDrawerBills] = useState<BillRow[]>([]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const loadTables = useCallback(async () => {
    if (!activeStore) return;
    const storeId = activeStore.id;
    const [tablesRes, ordersRes, customersRes] = await Promise.all([
      supabase
        .from('pos_tables')
        .select('*')
        .eq('store_id', storeId)
        .eq('is_active', true)
        .order('number', { ascending: true }),
      supabase
        .from('pos_orders')
        .select('*')
        .eq('store_id', storeId)
        .in('status', ['pending', 'preparing', 'ready', 'served']),
      supabase.from('pos_customers').select('*').eq('store_id', storeId),
    ]);

    setTables((tablesRes.data ?? []) as TableRow[]);
    setActiveOrders((ordersRes.data ?? []) as OrderRow[]);
    setCustomers((customersRes.data ?? []) as CustomerRow[]);
    setLoading(false);
  }, [activeStore, supabase]);

  useEffect(() => {
    setLoading(true);
    void loadTables();
  }, [loadTables]);

  useEffect(() => {
    if (!activeStore) return;
    const channel = supabase
      .channel(`tables-live-${activeStore.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_tables', filter: `store_id=eq.${activeStore.id}` },
        () => void loadTables(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_orders', filter: `store_id=eq.${activeStore.id}` },
        () => void loadTables(),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeStore, loadTables, supabase]);

  const orderByTableId = useMemo(() => {
    const map = new Map<string, OrderRow>();
    for (const o of activeOrders) {
      if (o.table_id) map.set(o.table_id, o);
    }
    return map;
  }, [activeOrders]);

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);

  const openTableDrawer = async (table: TableRow) => {
    setSelectedTable(table);
    const order = orderByTableId.get(table.id);
    if (!order || !activeStore) {
      setDrawerItems([]);
      setDrawerBills([]);
      return;
    }
    const [itemsRes, billsRes] = await Promise.all([
      supabase
        .from('pos_order_items')
        .select('*')
        .eq('store_id', activeStore.id)
        .eq('order_id', order.id)
        .order('id', { ascending: true }),
      supabase
        .from('pos_bills')
        .select('*')
        .eq('store_id', activeStore.id)
        .eq('order_id', order.id)
        .order('id', { ascending: true }),
    ]);
    setDrawerItems((itemsRes.data ?? []) as OrderItemRow[]);
    setDrawerBills((billsRes.data ?? []) as BillRow[]);
  };

  const floors = useMemo(() => {
    const set = new Set<string>();
    for (const t of tables) {
      if (t.floor) set.add(t.floor);
    }
    return Array.from(set);
  }, [tables]);

  const visibleTables = useMemo(
    () => tables.filter((t) => floorFilter === 'all' || t.floor === floorFilter),
    [tables, floorFilter],
  );

  const counts = useMemo(() => {
    let available = 0;
    let occupied = 0;
    let reserved = 0;
    for (const t of tables) {
      if (t.status === 'occupied' || orderByTableId.has(t.id)) occupied++;
      else if (t.status === 'reserved') reserved++;
      else available++;
    }
    return { available, occupied, reserved };
  }, [tables, orderByTableId]);

  const selectedOrder = selectedTable ? orderByTableId.get(selectedTable.id) : undefined;
  const selectedCustomer = selectedOrder?.customer_id
    ? customerMap.get(selectedOrder.customer_id)
    : selectedTable?.reservation_customer_id
      ? customerMap.get(selectedTable.reservation_customer_id)
      : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">
            {ar ? 'مراقبة الطاولات لحظياً' : 'Live Tables Monitor'}
          </h1>
          <p className="text-xs text-[var(--muted)] mt-1">
            {ar
              ? `متاحة: ${counts.available} · مشغولة: ${counts.occupied} · محجوزة: ${counts.reserved}`
              : `Available: ${counts.available} · Occupied: ${counts.occupied} · Reserved: ${counts.reserved}`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {floors.length > 0 && (
            <select
              value={floorFilter}
              onChange={(e) => setFloorFilter(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium"
            >
              <option value="all">{ar ? 'كل الطوابق' : 'All Floors'}</option>
              {floors.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => void loadTables()}
            className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)]"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {visibleTables.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-10 text-center text-sm text-[var(--muted)]">
          {ar ? 'لا توجد طاولات متاحة.' : 'No tables found.'}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {visibleTables.map((table) => {
            const activeOrder = orderByTableId.get(table.id);
            const isOccupied = table.status === 'occupied' || Boolean(activeOrder);
            const isReserved = !isOccupied && table.status === 'reserved';
            const seatedMins = activeOrder?.created_at
              ? Math.max(0, Math.floor((nowMs - new Date(activeOrder.created_at).getTime()) / 60_000))
              : null;

            return (
              <button
                key={table.id}
                type="button"
                onClick={() => void openTableDrawer(table)}
                className={`text-start rounded-2xl border p-4 space-y-3 transition-shadow hover:shadow-md ${
                  isOccupied
                    ? 'bg-red-50/70 border-red-200'
                    : isReserved
                      ? 'bg-amber-50/70 border-amber-200'
                      : 'bg-emerald-50/50 border-emerald-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-base">
                    {ar ? `طاولة ${table.number}` : `Table ${table.number}`}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      isOccupied
                        ? 'bg-red-100 text-red-800'
                        : isReserved
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {isOccupied
                      ? ar
                        ? 'مشغولة'
                        : 'Occupied'
                      : isReserved
                        ? ar
                          ? 'محجوزة'
                          : 'Reserved'
                        : ar
                          ? 'متاحة'
                          : 'Available'}
                  </span>
                </div>

                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <span className="inline-flex items-center gap-1">
                    <Users size={12} />
                    {activeOrder?.guest_count ?? table.capacity ?? 4}
                  </span>
                  {table.floor && <span>{table.floor}</span>}
                </div>

                {activeOrder ? (
                  <div className="pt-2 border-t border-black/10 space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold">#{activeOrder.order_number}</span>
                      <span className="font-bold">
                        {formatCurrency(Number(activeOrder.total || 0), currency, digits, lang)}
                      </span>
                    </div>
                    {seatedMins !== null && (
                      <div className="flex items-center gap-1 text-[11px] text-[var(--muted)]">
                        <Clock size={11} />
                        <span>
                          {seatedMins} {ar ? 'دقيقة' : 'min'} ·{' '}
                          {formatTimeOnly(activeOrder.created_at, tz, lang)}
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-[var(--muted)] pt-2 border-t border-black/5">
                    {isReserved
                      ? ar
                        ? 'حجز قائم'
                        : 'Reserved'
                      : ar
                        ? 'جاهزة لاستقبال الضيوف'
                        : 'Ready for guests'}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Read-Only Table Detail Drawer */}
      {selectedTable && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="w-full max-w-md bg-[var(--surface)] h-full overflow-y-auto p-5 space-y-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <div>
                <h2 className="font-bold text-lg">
                  {ar ? `طاولة ${selectedTable.number}` : `Table ${selectedTable.number}`}
                </h2>
                <p className="text-xs text-[var(--muted)]">
                  {selectedTable.floor || ''} {selectedTable.section ? `· ${selectedTable.section}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTable(null)}
                className="p-1.5 rounded-lg border border-[var(--border)]"
              >
                <X size={16} />
              </button>
            </div>

            {selectedCustomer && (
              <div className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs space-y-1">
                <p className="font-semibold">{selectedCustomer.name}</p>
                {selectedCustomer.phone && <p dir="ltr">{selectedCustomer.phone}</p>}
              </div>
            )}

            {selectedOrder ? (
              <>
                <div className="flex items-center justify-between text-sm">
                  <span className="font-mono font-bold">#{selectedOrder.order_number}</span>
                  <span className="rounded-full bg-[var(--brand-soft)] text-[var(--brand)] px-2.5 py-0.5 text-xs font-semibold">
                    {selectedOrder.status}
                  </span>
                </div>

                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--muted)]">
                    {ar ? 'الأصناف المطلوبة' : 'Order Items'}
                  </h3>
                  <div className="divide-y divide-[var(--border)] border rounded-xl border-[var(--border)]">
                    {drawerItems.map((item) => (
                      <div key={item.id} className="p-3 text-xs flex items-center justify-between gap-2">
                        <div>
                          <p className="font-medium">
                            {item.quantity} × {item.product_name}
                          </p>
                          <p className="text-[11px] text-[var(--muted)]">{item.status}</p>
                        </div>
                        <span className="font-semibold">
                          {formatCurrency(Number(item.total || 0), currency, digits, lang)}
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
                    <span>{ar ? 'الضريبة' : 'Tax'}</span>
                    <span>{formatCurrency(Number(selectedOrder.tax_amount || 0), currency, digits, lang)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-sm pt-1.5 border-t border-[var(--border)]">
                    <span>{ar ? 'الإجمالي' : 'Total'}</span>
                    <span>{formatCurrency(Number(selectedOrder.total || 0), currency, digits, lang)}</span>
                  </div>
                </div>

                {drawerBills.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-[var(--muted)]">
                      {ar ? 'الفواتير' : 'Bills'}
                    </h3>
                    {drawerBills.map((b) => (
                      <div key={b.id} className="rounded-xl border border-[var(--border)] p-3 text-xs flex justify-between">
                        <span>
                          {b.bill_number} ({b.payment_status})
                        </span>
                        <span className="font-semibold">
                          {formatCurrency(Number(b.paid_amount || 0), currency, digits, lang)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm text-[var(--muted)]">
                {ar ? 'لا يوجد طلب نشط على هذه الطاولة حالياً.' : 'No active order on this table.'}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
