'use client';

import { useMemo, useState } from 'react';
import type { AxiosInstance } from 'axios';
import {
  Bell,
  CheckCircle2,
  List,
  MapPinned,
  Package,
  Search,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { TableTurnoverBadge } from '@/components/tables/TableTurnoverBadge';
import FloorplanEditor from '@/components/tables/FloorplanEditor';
import { TABLE_STATUS_LABEL_KEYS } from '@/lib/i18n-enums';
import { compareTableLabels, sortTablesNaturally } from '@shared/table-sort';
import type { Order, Table } from '@/lib/types';
import {
  getActiveOrderOfTable,
  getDraftLineCount,
  getReadyItemCount,
  resolveTableStatus,
  TAKEAWAY_KEY,
  type HeldOrderSummary,
  type ServerTable,
  type TableDraft,
  type TableFilter,
} from './types';

interface ServerTablesPanelProps {
  tables: ServerTable[];
  selectedTableId: string;
  draftsByTable: Record<string, TableDraft>;
  heldOrdersByTable: Map<string, HeldOrderSummary>;
  apiClient: AxiosInstance | null;
  disabled?: boolean;
  canManageTables: boolean;
  activeFilter: TableFilter;
  onFilterChange: (filter: TableFilter) => void;
  formatPrice: (amount: number | string) => string;
  onSelectTable: (tableId: string) => void;
  onMarkTableAvailable?: (tableId: string) => void;
  onFloorplanRefresh?: () => void;
  viewMode: 'list' | 'plan';
  onViewModeChange: (mode: 'list' | 'plan') => void;
  compact?: boolean;
}

const statusDotClasses: Record<Table['status'], string> = {
  available: 'bg-emerald-500',
  occupied: 'bg-orange-500',
  reserved: 'bg-amber-500',
  cleaning: 'bg-gray-400',
  held: 'bg-sky-500',
};

const statusCardClasses: Record<Table['status'], string> = {
  available: 'border-border hover:border-brand/50',
  occupied: 'border-orange-300/80 dark:border-orange-800/60 bg-orange-50/40 dark:bg-orange-950/20',
  reserved: 'border-amber-300/80 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/20',
  cleaning: 'border-gray-300 dark:border-border bg-muted/40 opacity-85',
  held: 'border-sky-300/80 dark:border-sky-800/60 bg-sky-50/40 dark:bg-sky-950/20',
};

export function ServerTablesPanel({
  tables,
  selectedTableId,
  draftsByTable,
  heldOrdersByTable,
  apiClient,
  disabled = false,
  canManageTables,
  activeFilter,
  onFilterChange,
  formatPrice,
  onSelectTable,
  onMarkTableAvailable,
  onFloorplanRefresh,
  viewMode,
  onViewModeChange,
}: ServerTablesPanelProps) {
  const t = useTranslations('serverApp');
  const tTables = useTranslations('tables');
  const tCommon = useTranslations('common');
  const [query, setQuery] = useState('');
  const [selectedFloor, setSelectedFloor] = useState<string>('all');

  const floors = useMemo(
    () =>
      [...new Set(tables.map((tb) => tb.floor?.trim()).filter((f): f is string => Boolean(f)))].sort(
        compareTableLabels,
      ),
    [tables],
  );
  const hasUnassigned = useMemo(() => tables.some((tb) => !tb.floor?.trim()), [tables]);

  const counts = useMemo(() => {
    let ready = 0;
    let occupied = 0;
    let available = 0;
    let reservedCleaning = 0;
    let draft = 0;
    for (const tb of tables) {
      const status = resolveTableStatus(tb);
      const order = getActiveOrderOfTable(tb);
      if (getReadyItemCount(order) > 0) ready += 1;
      if (status === 'occupied') occupied += 1;
      else if (status === 'available') available += 1;
      else if (status === 'reserved' || status === 'cleaning') reservedCleaning += 1;
      if (getDraftLineCount(draftsByTable[tb.id]) > 0 || heldOrdersByTable.has(tb.id)) draft += 1;
    }
    return { all: tables.length, ready, occupied, available, reservedCleaning, draft };
  }, [tables, draftsByTable, heldOrdersByTable]);

  const filteredTables = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = tables.filter((tb) => {
      const floor = tb.floor?.trim() || '';
      if (selectedFloor === '__unassigned__' && floor) return false;
      if (selectedFloor !== 'all' && selectedFloor !== '__unassigned__' && floor !== selectedFloor) {
        return false;
      }

      const status = resolveTableStatus(tb);
      const order = getActiveOrderOfTable(tb);
      const hasReady = getReadyItemCount(order) > 0;
      const hasDraft = getDraftLineCount(draftsByTable[tb.id]) > 0 || heldOrdersByTable.has(tb.id);

      if (activeFilter === 'ready' && !hasReady) return false;
      if (activeFilter === 'occupied' && status !== 'occupied') return false;
      if (activeFilter === 'available' && status !== 'available') return false;
      if (activeFilter === 'reserved_cleaning' && status !== 'reserved' && status !== 'cleaning') {
        return false;
      }
      if (activeFilter === 'draft' && !hasDraft) return false;

      if (q) {
        const label = String(tb.name || tb.number || '').toLowerCase();
        const section = String(tb.section || '').toLowerCase();
        const orderNum = String(order?.order_number || '').toLowerCase();
        const reserved = String(tb.reservation_customer_name || '').toLowerCase();
        return label.includes(q) || section.includes(q) || orderNum.includes(q) || reserved.includes(q);
      }
      return true;
    });
    return sortTablesNaturally(
      matched.map((tb) => ({
        ...tb,
        name: tb.name || tb.number || tb.id,
      })),
    );
  }, [tables, query, selectedFloor, activeFilter, draftsByTable, heldOrdersByTable]);

  const floorplanTables = useMemo(
    () =>
      tables.map(
        (tb) =>
          ({
            ...tb,
            name: tb.name || tb.number || tb.id,
            status: resolveTableStatus(tb),
            capacity: tb.capacity ?? 4,
            floor: tb.floor ?? null,
            section: tb.section ?? null,
            position_x: tb.position_x ?? null,
            position_y: tb.position_y ?? null,
            kitchen_station_id: tb.kitchen_station_id ?? null,
            is_active: tb.is_active !== false && tb.is_active !== 0,
            activeOrder: getActiveOrderOfTable(tb) as unknown as Order | null,
            current_order: getActiveOrderOfTable(tb) as unknown as Order | null,
          }) as unknown as Table,
      ),
    [tables],
  );

  const ordersByTable = useMemo(() => {
    const map = new Map<string, Order[]>();
    for (const tb of tables) {
      const order = getActiveOrderOfTable(tb);
      if (order) map.set(tb.id, [order as unknown as Order]);
    }
    return map;
  }, [tables]);

  const takeawayDraftCount = getDraftLineCount(draftsByTable[TAKEAWAY_KEY]);

  const filterChips: Array<{ id: TableFilter; label: string; count: number; highlight?: boolean }> = [
    { id: 'all', label: t('filterAll'), count: counts.all },
    ...(counts.ready > 0 || activeFilter === 'ready'
      ? [{ id: 'ready' as const, label: t('filterReady'), count: counts.ready, highlight: true }]
      : []),
    { id: 'occupied', label: t('filterOccupied'), count: counts.occupied },
    { id: 'available', label: t('filterAvailable'), count: counts.available },
    ...(counts.reservedCleaning > 0 || activeFilter === 'reserved_cleaning'
      ? [{ id: 'reserved_cleaning' as const, label: t('filterReservedCleaning'), count: counts.reservedCleaning }]
      : []),
    ...(counts.draft > 0 || activeFilter === 'draft'
      ? [{ id: 'draft' as const, label: t('filterDrafts'), count: counts.draft }]
      : []),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 pb-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('tables')}
          </h2>
          <div className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5">
            <button
              type="button"
              onClick={() => onViewModeChange('list')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                viewMode === 'list'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <List size={12} />
              {tTables('floorplanViewList')}
            </button>
            <button
              type="button"
              onClick={() => onViewModeChange('plan')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                viewMode === 'plan'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <MapPinned size={12} />
              {tTables('floorplanViewPlan')}
            </button>
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={() => onSelectTable(TAKEAWAY_KEY)}
          className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start text-sm font-semibold transition-colors disabled:opacity-50 ${
            selectedTableId === TAKEAWAY_KEY
              ? 'border-brand bg-brand/10 text-brand dark:text-indigo-300'
              : 'border-dashed border-border bg-background text-foreground hover:border-brand/50 hover:bg-muted/40'
          }`}
        >
          <span className="inline-flex items-center gap-2 truncate">
            <Package size={15} className="shrink-0" />
            <span className="truncate">{t('quickTakeaway')}</span>
          </span>
          {takeawayDraftCount > 0 && (
            <span className="rounded-full bg-brand px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
              <Ltr>{takeawayDraftCount}</Ltr>
            </span>
          )}
        </button>

        {viewMode === 'list' && (
          <>
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('searchTables')}
                className="h-9 w-full rounded-lg border border-border bg-background ps-8 pe-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={tCommon('clear')}
                  className="absolute end-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {(floors.length > 0 && (floors.length > 1 || hasUnassigned)) && (
              <div className="flex flex-nowrap gap-1 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedFloor('all')}
                  className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    selectedFloor === 'all'
                      ? 'border-brand bg-brand text-white'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {tTables('allFloors')}
                </button>
                {floors.map((floor) => (
                  <button
                    key={floor}
                    type="button"
                    onClick={() => setSelectedFloor(floor)}
                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      selectedFloor === floor
                        ? 'border-brand bg-brand text-white'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {floor}
                  </button>
                ))}
                {hasUnassigned && (
                  <button
                    type="button"
                    onClick={() => setSelectedFloor('__unassigned__')}
                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      selectedFloor === '__unassigned__'
                        ? 'border-brand bg-brand text-white'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {tTables('floorplanUnassigned')}
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-nowrap gap-1 overflow-x-auto pb-0.5">
              {filterChips.map((chip) => {
                const selected = activeFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => onFilterChange(chip.id)}
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold transition-colors ${
                      selected
                        ? chip.highlight
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-brand bg-brand text-white'
                        : chip.highlight
                          ? 'border-emerald-500/60 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <span>{chip.label}</span>
                    <span className="tabular-nums opacity-85">
                      <Ltr>({chip.count})</Ltr>
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {viewMode === 'plan' ? (
        <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-background/40 p-2">
          <FloorplanEditor
            mode="service"
            canManage={false}
            tables={floorplanTables}
            ordersByTable={ordersByTable}
            apiClient={apiClient || undefined}
            selectedTableId={selectedTableId}
            onSelectTable={(tb) => onSelectTable(tb.id)}
            onSaved={onFloorplanRefresh}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pe-0.5">
          {filteredTables.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">{t('noMatchingTables')}</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-1">
              {filteredTables.map((table) => {
                const selected = table.id === selectedTableId;
                const order = getActiveOrderOfTable(table);
                const status = resolveTableStatus(table);
                const readyCount = getReadyItemCount(order);
                const draftCount = getDraftLineCount(draftsByTable[table.id]);
                const held = heldOrdersByTable.get(table.id);
                const seatedAt = table.seated_at || order?.created_at || null;
                const statusLabel = tTables(TABLE_STATUS_LABEL_KEYS[status]);
                const orderTotal = order?.total != null ? Number(order.total) : null;

                return (
                  <div
                    key={table.id}
                    className={`rounded-xl border transition-colors ${
                      selected
                        ? 'border-brand bg-brand-light/40 ring-1 ring-brand/40 dark:bg-[var(--color-brand-light)]'
                        : statusCardClasses[status]
                    }`}
                  >
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onSelectTable(table.id)}
                      className="flex w-full flex-col gap-1 p-2.5 text-start disabled:opacity-50"
                    >
                      <div className="flex w-full items-center justify-between gap-1.5">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 shrink-0 rounded-full ${statusDotClasses[status]}`}
                          />
                          <span className="truncate text-sm font-bold text-foreground">
                            {table.name || table.number}
                          </span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
                          <Users size={10} />
                          <Ltr>{table.capacity ?? 4}</Ltr>
                        </span>
                      </div>

                      <div className="flex w-full flex-wrap items-center justify-between gap-1 text-[11px]">
                        <span className="font-medium text-muted-foreground">{statusLabel}</span>
                        {orderTotal !== null && orderTotal > 0 && (
                          <span className="font-bold tabular-nums text-foreground">
                            <Ltr>{formatPrice(orderTotal)}</Ltr>
                          </span>
                        )}
                      </div>

                      {order && (
                        <div className="flex w-full flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-[10px] font-medium text-muted-foreground">
                            <Ltr>#{order.order_number}</Ltr>
                          </span>
                          {seatedAt && <TableTurnoverBadge seatedAt={seatedAt} />}
                        </div>
                      )}

                      {!order && status === 'reserved' && table.reservation_customer_name && (
                        <p className="truncate text-[10px] font-medium text-amber-700 dark:text-amber-300">
                          {table.reservation_customer_name}
                        </p>
                      )}

                      <div className="flex w-full flex-wrap items-center gap-1 pt-0.5">
                        {readyCount > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            <Bell size={10} />
                            {t('readyCountBadge', { count: readyCount })}
                          </span>
                        )}
                        {draftCount > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-brand px-1.5 py-0.5 text-[10px] font-bold text-white">
                            <Sparkles size={10} />
                            {t('draftCountBadge', { count: draftCount })}
                          </span>
                        )}
                        {held && draftCount === 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            {t('heldBadge', {
                              count: held.items.reduce((s, it) => s + Number(it.quantity || 0), 0),
                            })}
                          </span>
                        )}
                      </div>
                    </button>

                    {status === 'cleaning' && canManageTables && onMarkTableAvailable && (
                      <div className="border-t border-border/70 px-2 py-1.5">
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => onMarkTableAvailable(table.id)}
                          className="flex w-full items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <CheckCircle2 size={12} />
                          {t('markTableAvailable')}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
