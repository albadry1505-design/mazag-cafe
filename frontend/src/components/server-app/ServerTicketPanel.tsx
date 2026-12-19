'use client';

import { useState } from 'react';
import {
  ArrowRightLeft,
  Ban,
  Bell,
  CheckCircle2,
  Circle,
  CopyPlus,
  CreditCard,
  Eye,
  Flame,
  Minus,
  Package,
  Pause,
  Play,
  Plus,
  Printer,
  Scissors,
  Send,
  SquarePen,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { useTranslations, type AppConfig } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { formatItemHeading } from '@/lib/printer/item-heading';
import { receiptChargeLines } from '@/lib/charges';
import {
  calculateDraftTotal,
  isDisplayableOrderItem,
  resolveTableStatus,
  TAKEAWAY_KEY,
  type CustomerSearchResult,
  type DraftLine,
  type HeldOrderSummary,
  type ServerOrder,
  type ServerOrderItem,
  type ServerTable,
  type TableDraft,
} from './types';

type ServerAppKey = keyof AppConfig['Messages']['serverApp'];

function itemStatusIcon(status: string, t: (key: ServerAppKey) => string) {
  if (status === 'preparing')
    return (
      <Flame
        size={15}
        className="shrink-0 text-orange-500 dark:text-orange-400"
        aria-label={t('statusPreparing')}
      />
    );
  if (status === 'ready')
    return (
      <Bell
        size={15}
        className="shrink-0 text-emerald-600 dark:text-emerald-400"
        aria-label={t('statusReady')}
      />
    );
  if (status === 'served')
    return (
      <CheckCircle2
        size={15}
        className="shrink-0 text-blue-600 dark:text-blue-400"
        aria-label={t('statusServed')}
      />
    );
  return (
    <Circle
      size={15}
      className="shrink-0 text-gray-400 dark:text-gray-500"
      aria-label={t('statusWaiting')}
    />
  );
}

interface ServerTicketPanelProps {
  selectedTableId: string;
  activeTable: ServerTable | null;
  currentOrder: ServerOrder | null;
  orderLoaded: boolean;
  tableDraft: TableDraft;
  heldOrder: HeldOrderSummary | null;
  customerResults: CustomerSearchResult[];
  customerSearched: boolean;
  sending: boolean;
  busyActionId: string | null;
  kdsEnabled: boolean;
  billPrintingEnabled: boolean;
  rushPrintBillWithKot?: boolean;
  splitChecksEnabled: boolean;
  canMoveTable: boolean;
  canCreateOrders: boolean;
  canUpdateStatus: boolean;
  canCancelItems: boolean;
  canVoidItems: boolean;
  canUpdateOrderCustomer: boolean;
  canManageTables: boolean;
  canManageHeldOrders: boolean;
  canReadBills: boolean;
  canGenerateBills: boolean;
  canTakePayment: boolean;
  formatPrice: (amount: number | string) => string;
  onMoveTable: () => void;
  onConvertToTakeaway: () => void;
  onMarkTableAvailable: () => void;
  onCustomerPhoneChange: (val: string) => void;
  onCustomerNameChange: (val: string) => void;
  onSelectCustomer: (customer: CustomerSearchResult) => void;
  onClearCustomer: () => void;
  onGuestCountChange: (count: number) => void;
  onOrderNotesChange: (val: string) => void;
  onAppendQuickNote: (note: string) => void;
  onChangeQty: (lineId: string, delta: number) => void;
  onEditDraftLine: (line: DraftLine) => void;
  onRemoveDraftLine: (lineId: string) => void;
  onRepeatOrderItem: (item: ServerOrderItem) => void;
  onServeItem: (item: ServerOrderItem) => void;
  onServeAllReady: () => void;
  onCancelPendingItem: (item: ServerOrderItem) => void;
  onVoidItem: (item: ServerOrderItem) => void;
  onCancelOrder: () => void;
  onHoldDraft: () => void;
  onResumeHeld: () => void;
  onDiscardHeld: () => void;
  onOpenBillPreview: () => void;
  onPrintBill: () => void;
  onOpenSplitCheck: () => void;
  onOpenPayment: () => void;
  onToggleRushPrintBillWithKot?: () => void;
  onSendDraft: () => void;
}

const QUICK_NOTE_KEYS: ServerAppKey[] = [
  'quickNoteNoSugar',
  'quickNoteLessIce',
  'quickNoteHot',
  'quickNoteServeTogether',
  'quickNoteToGo',
];

export function ServerTicketPanel({
  selectedTableId,
  activeTable,
  currentOrder,
  orderLoaded,
  tableDraft,
  heldOrder,
  customerResults,
  customerSearched,
  sending,
  busyActionId,
  kdsEnabled,
  billPrintingEnabled,
  rushPrintBillWithKot = false,
  splitChecksEnabled,
  canMoveTable,
  canCreateOrders,
  canUpdateStatus,
  canCancelItems,
  canVoidItems,
  canUpdateOrderCustomer,
  canManageTables,
  canManageHeldOrders,
  canReadBills,
  canGenerateBills,
  canTakePayment,
  formatPrice,
  onMoveTable,
  onConvertToTakeaway,
  onMarkTableAvailable,
  onCustomerPhoneChange,
  onCustomerNameChange,
  onSelectCustomer,
  onClearCustomer,
  onGuestCountChange,
  onOrderNotesChange,
  onAppendQuickNote,
  onChangeQty,
  onEditDraftLine,
  onRemoveDraftLine,
  onRepeatOrderItem,
  onServeItem,
  onServeAllReady,
  onCancelPendingItem,
  onVoidItem,
  onCancelOrder,
  onHoldDraft,
  onResumeHeld,
  onDiscardHeld,
  onOpenBillPreview,
  onPrintBill,
  onOpenSplitCheck,
  onOpenPayment,
  onToggleRushPrintBillWithKot,
  onSendDraft,
}: ServerTicketPanelProps) {
  const t = useTranslations('serverApp');
  const tTables = useTranslations('tables');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const [showVoided, setShowVoided] = useState(false);

  const isTakeaway = selectedTableId === TAKEAWAY_KEY;
  const tableStatus = activeTable ? resolveTableStatus(activeTable) : 'available';
  const busy = sending || Boolean(busyActionId);

  const allItems = currentOrder?.items || [];
  const activeItems = allItems.filter(isDisplayableOrderItem);
  const voidedItems = allItems.filter(
    (it) => !it.superseded && ['cancelled', 'voided', 'refunded'].includes(it.status),
  );
  const readyItems = activeItems.filter((it) =>
    kdsEnabled ? it.status === 'ready' : it.status !== 'served',
  );

  const draftTotal = calculateDraftTotal(tableDraft.lines);
  const existingOrderTotal = Number(currentOrder?.total || 0);
  const projectedTotal = existingOrderTotal + draftTotal;

  const subtotal = Number(currentOrder?.subtotal || 0);
  const discount = Number(currentOrder?.discount_amount || 0);
  const serviceCharge = Number(currentOrder?.service_charge || 0);
  const packagingCharge = Number(currentOrder?.packaging_charge || 0);
  const deliveryCharge = Number(currentOrder?.delivery_charge || 0);
  const tax = Number(currentOrder?.tax_amount || 0);
  const customCharges = currentOrder ? receiptChargeLines(currentOrder.charges_breakdown) : [];

  const canEditCustomer = !currentOrder || canUpdateOrderCustomer;
  const canHold =
    !isTakeaway &&
    !currentOrder &&
    Boolean(activeTable) &&
    tableStatus === 'available' &&
    tableDraft.lines.length > 0 &&
    canManageHeldOrders;
  const canSplit =
    Boolean(currentOrder) &&
    currentOrder?.type === 'dine_in' &&
    splitChecksEnabled &&
    canReadBills &&
    canGenerateBills;
  const canPay = Boolean(currentOrder) && canTakePayment && canGenerateBills;

  const statusLabelForOrder = (status: string) => {
    if (status === 'preparing') return t('statusPreparing');
    if (status === 'ready') return t('statusReady');
    if (status === 'served') return t('statusServed');
    return t('statusWaiting');
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <div className="shrink-0 space-y-2 border-b border-border pb-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {isTakeaway && <Package size={15} className="shrink-0 text-brand" />}
              <h2 className="truncate text-sm font-bold text-foreground">
                {isTakeaway
                  ? t('quickTakeaway')
                  : activeTable
                    ? t('tableLabel', { name: activeTable.name || String(activeTable.number) })
                    : t('currentTicket')}
              </h2>
            </div>
            {currentOrder && (
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="font-semibold text-foreground">
                  <Ltr>#{currentOrder.order_number}</Ltr>
                </span>
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-foreground">
                  {statusLabelForOrder(currentOrder.status)}
                </span>
                {currentOrder.guest_count ? (
                  <span className="inline-flex items-center gap-0.5">
                    <Users size={11} />
                    <Ltr>{currentOrder.guest_count}</Ltr>
                  </span>
                ) : null}
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
            {currentOrder && activeTable && !isTakeaway && canMoveTable && (
              <button
                type="button"
                disabled={busy}
                onClick={onMoveTable}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-[11px] font-semibold text-brand hover:bg-muted disabled:opacity-50"
              >
                <ArrowRightLeft size={12} />
                {tTables('moveTable')}
              </button>
            )}
            {currentOrder && currentOrder.type === 'dine_in' && canCreateOrders && (
              <button
                type="button"
                disabled={busy}
                onClick={onConvertToTakeaway}
                title={t('convertToTakeaway')}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-[11px] font-semibold text-foreground hover:bg-muted disabled:opacity-50"
              >
                <Package size={12} />
                {t('convertToTakeawayShort')}
              </button>
            )}
            {!currentOrder && !isTakeaway && tableStatus === 'cleaning' && canManageTables && (
              <button
                type="button"
                disabled={busy}
                onClick={onMarkTableAvailable}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <CheckCircle2 size={12} />
                {t('markTableAvailable')}
              </button>
            )}
          </div>
        </div>

        {/* Held order banner */}
        {!currentOrder && !isTakeaway && heldOrder && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-sky-300/70 bg-sky-50 px-2.5 py-2 text-xs dark:border-sky-800/60 dark:bg-sky-950/30">
            <span className="font-medium text-sky-800 dark:text-sky-200">
              {t('heldOrderBanner', {
                count: heldOrder.items.reduce((s, it) => s + Number(it.quantity || 0), 0),
              })}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={busy}
                onClick={onResumeHeld}
                className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                <Play size={11} />
                {t('resumeHeld')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onDiscardHeld}
                aria-label={tCommon('delete')}
                className="rounded-md p-1 text-sky-700 hover:bg-sky-100 dark:text-sky-300 dark:hover:bg-sky-900/50"
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        )}

        {/* Guest count for new dine-in orders */}
        {!currentOrder && !isTakeaway && (
          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-2.5 py-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Users size={13} />
              {tPos('pax')}
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={busy || tableDraft.guestCount <= 1}
                onClick={() => onGuestCountChange(Math.max(1, tableDraft.guestCount - 1))}
                aria-label={tPos('decreasePax')}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card disabled:opacity-40"
              >
                <Minus size={13} />
              </button>
              <span className="w-6 text-center text-xs font-bold tabular-nums text-foreground">
                <Ltr>{tableDraft.guestCount}</Ltr>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => onGuestCountChange(tableDraft.guestCount + 1)}
                aria-label={tPos('increasePax')}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card disabled:opacity-40"
              >
                <Plus size={13} />
              </button>
            </div>
          </div>
        )}

        {/* Customer lookup/link */}
        {canEditCustomer ? (
          <div className="space-y-1">
            {tableDraft.customerMatch ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-300/70 bg-emerald-50/70 px-2.5 py-1.5 text-xs dark:border-emerald-800/50 dark:bg-emerald-950/30">
                <span className="min-w-0 truncate font-semibold text-emerald-800 dark:text-emerald-200">
                  {tableDraft.customerMatch.name}
                  {tableDraft.customerPhone && (
                    <span className="ms-1.5 font-normal opacity-80">
                      <Ltr>{tableDraft.customerPhone}</Ltr>
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClearCustomer}
                  aria-label={tCommon('clear')}
                  className="shrink-0 rounded p-0.5 text-emerald-700 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
                >
                  <X size={13} />
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  value={tableDraft.customerPhone}
                  disabled={busy}
                  onChange={(e) => onCustomerPhoneChange(e.target.value)}
                  dir="ltr"
                  placeholder={t('phonePlaceholder')}
                  className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
                />
                <input
                  value={tableDraft.customerName}
                  disabled={busy}
                  onChange={(e) => onCustomerNameChange(e.target.value)}
                  placeholder={t('customerNamePlaceholder')}
                  className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
                />
              </div>
            )}
            {!tableDraft.customerMatch && customerResults.length > 0 && (
              <div className="max-h-32 overflow-y-auto rounded-lg border border-border bg-card shadow-sm">
                {customerResults.map((cust) => (
                  <button
                    key={cust.id}
                    type="button"
                    disabled={busy}
                    onClick={() => onSelectCustomer(cust)}
                    className="flex w-full items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5 text-start text-xs last:border-0 hover:bg-muted"
                  >
                    <span className="truncate font-medium text-foreground">{cust.name}</span>
                    {cust.phone && (
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        <Ltr>{cust.phone}</Ltr>
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {customerSearched && !tableDraft.customerMatch && customerResults.length === 0 && (
              <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                {tPos('newCustomerEnterName')}
              </p>
            )}
          </div>
        ) : (
          currentOrder?.customer && (
            <div className="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs">
              <span className="font-semibold text-foreground">{currentOrder.customer.name}</span>
              {currentOrder.customer.phone && (
                <span className="ms-2 text-muted-foreground">
                  <Ltr>{currentOrder.customer.phone}</Ltr>
                </span>
              )}
            </div>
          )
        )}
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-2.5 pe-0.5">
        {/* Existing kitchen order */}
        {currentOrder && activeItems.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase text-muted-foreground">
                {t('kitchen')} ({activeItems.length})
              </p>
              {canUpdateStatus && readyItems.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onServeAllReady}
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 size={12} />
                  {t('serveAllReady', { count: readyItems.length })}
                </button>
              )}
            </div>

            {currentOrder.special_instructions && (
              <p className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                {currentOrder.special_instructions}
              </p>
            )}

            <div className="space-y-2">
              {activeItems.map((item) => {
                const canServeThis =
                  canUpdateStatus && (kdsEnabled ? item.status === 'ready' : item.status !== 'served');
                const canCancelThis = canCancelItems && item.status === 'pending';
                const canVoidThis =
                  canVoidItems && (item.status === 'preparing' || item.status === 'ready');
                const isReady = item.status === 'ready';
                return (
                  <div
                    key={item.id}
                    className={`rounded-lg border p-2 text-xs ${
                      isReady
                        ? 'border-emerald-400/80 bg-emerald-50/50 dark:border-emerald-700 dark:bg-emerald-950/25'
                        : 'border-border bg-background/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-start gap-1.5">
                        <span className="mt-0.5">{itemStatusIcon(item.status, t)}</span>
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-foreground">
                            <Ltr>{item.quantity}</Ltr> ×{' '}
                            {formatItemHeading(item.product_name, item.variant_selection)}
                          </p>
                          {item.addons && item.addons.length > 0 && (
                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                              {item.addons
                                .map(
                                  (a) =>
                                    `+ ${a.name || a.addon_name || ''}${(a.quantity || 1) > 1 ? ` ×${a.quantity}` : ''}`,
                                )
                                .join(' · ')}
                            </p>
                          )}
                          {item.special_instructions && (
                            <p className="mt-0.5 italic text-muted-foreground">
                              {item.special_instructions}
                            </p>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 font-semibold tabular-nums text-foreground">
                        <Ltr>{formatPrice(item.total ?? item.subtotal ?? 0)}</Ltr>
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1">
                      {canServeThis && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onServeItem(item)}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <CheckCircle2 size={11} />
                          {t('markServed')}
                        </button>
                      )}
                      {item.product_id && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onRepeatOrderItem(item)}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                        >
                          <CopyPlus size={11} />
                          {t('repeatItem')}
                        </button>
                      )}
                      {canCancelThis && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onCancelPendingItem(item)}
                          aria-label={tCommon('removeItem')}
                          className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50/70 px-2 py-1 text-[11px] font-medium text-red-600 hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300"
                        >
                          <Trash2 size={11} />
                          {t('cancelItem')}
                        </button>
                      )}
                      {canVoidThis && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onVoidItem(item)}
                          className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50/70 px-2 py-1 text-[11px] font-medium text-red-600 hover:bg-red-100 disabled:opacity-50 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300"
                        >
                          <Ban size={11} />
                          {t('voidItem')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {voidedItems.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowVoided((prev) => !prev)}
                  className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                >
                  {t('voidedItemsCount', { count: voidedItems.length })}
                </button>
                {showVoided && (
                  <div className="mt-1 space-y-1 border-s-2 border-red-200 ps-2 dark:border-red-900/50">
                    {voidedItems.map((vi) => (
                      <p key={vi.id} className="text-[11px] text-muted-foreground line-through">
                        <Ltr>{vi.quantity}</Ltr> ×{' '}
                        {formatItemHeading(vi.product_name, vi.variant_selection)}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Existing order totals */}
            <div className="space-y-1 rounded-lg border border-dashed border-border bg-muted/30 px-2.5 py-2 text-xs">
              <div className="flex justify-between text-muted-foreground">
                <span>{t('orderSlipSubtotal')}</span>
                <span className="tabular-nums text-foreground">
                  <Ltr>{formatPrice(subtotal)}</Ltr>
                </span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                  <span>{t('orderSlipDiscount')}</span>
                  <span className="tabular-nums">
                    <Ltr>-{formatPrice(discount)}</Ltr>
                  </span>
                </div>
              )}
              {serviceCharge > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>{t('orderSlipServiceCharge')}</span>
                  <span className="tabular-nums text-foreground">
                    <Ltr>{formatPrice(serviceCharge)}</Ltr>
                  </span>
                </div>
              )}
              {packagingCharge > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>{t('orderSlipPackagingCharge')}</span>
                  <span className="tabular-nums text-foreground">
                    <Ltr>{formatPrice(packagingCharge)}</Ltr>
                  </span>
                </div>
              )}
              {deliveryCharge > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>{t('orderSlipDeliveryCharge')}</span>
                  <span className="tabular-nums text-foreground">
                    <Ltr>{formatPrice(deliveryCharge)}</Ltr>
                  </span>
                </div>
              )}
              {customCharges.map((ch) => (
                <div key={ch.id} className="flex justify-between text-muted-foreground">
                  <span>{ch.name}</span>
                  <span className="tabular-nums text-foreground">
                    <Ltr>{formatPrice(ch.amount)}</Ltr>
                  </span>
                </div>
              ))}
              {tax > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>{t('orderSlipTax')}</span>
                  <span className="tabular-nums text-foreground">
                    <Ltr>{formatPrice(tax)}</Ltr>
                  </span>
                </div>
              )}
              <div className="flex justify-between border-t border-border pt-1 text-sm font-bold text-foreground">
                <span>{t('currentOrderTotal')}</span>
                <span className="tabular-nums">
                  <Ltr>{formatPrice(existingOrderTotal)}</Ltr>
                </span>
              </div>
            </div>

            {/* Order-level actions */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={onOpenBillPreview}
                className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
              >
                <Eye size={13} />
                {t('previewBill')}
              </button>
              {billPrintingEnabled && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onPrintBill}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <Printer size={13} />
                  {busyActionId === 'print-bill' ? t('printingBill') : t('printCheck')}
                </button>
              )}
              {canSplit && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onOpenSplitCheck}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <Scissors size={13} />
                  {t('splitCheck')}
                </button>
              )}
              {canPay && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onOpenPayment}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CreditCard size={13} />
                  {t('takePayment')}
                </button>
              )}
              {canUpdateStatus && !['completed', 'cancelled'].includes(currentOrder.status) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onCancelOrder}
                  className="col-span-2 flex h-8 items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-red-50/60 text-xs font-medium text-red-600 hover:bg-red-100 disabled:opacity-50 dark:border-red-900/40 dark:bg-red-950/20 dark:text-red-300"
                >
                  <Ban size={12} />
                  {t('cancelOrder')}
                </button>
              )}
            </div>
          </div>
        )}

        {/* New draft lines */}
        <div className={currentOrder && activeItems.length > 0 ? 'border-t border-border pt-3' : ''}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase text-muted-foreground">{t('newItems')}</p>
            {canHold && (
              <button
                type="button"
                disabled={busy}
                onClick={onHoldDraft}
                className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300"
              >
                <Pause size={11} />
                {t('holdTable')}
              </button>
            )}
          </div>

          {tableDraft.lines.length === 0 ? (
            <p className="py-5 text-center text-xs text-muted-foreground">{t('emptyDraft')}</p>
          ) : (
            <div className="space-y-2">
              {tableDraft.lines.map((line) => {
                const addonTotal = line.addons.reduce(
                  (sum, a) => sum + Number(a.price || 0) * (a.quantity || 1),
                  0,
                );
                const lineTotal =
                  ((Number(line.variant?.price ?? line.product.price) || 0) + addonTotal) *
                  line.quantity;
                return (
                  <div key={line.id} className="rounded-lg border border-border bg-card p-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">
                          {line.variant
                            ? `${line.product.name} (${line.variant.name})`
                            : line.product.name}
                        </span>
                        {line.addons.length > 0 && (
                          <div className="mt-0.5 space-y-0.5">
                            {line.addons.map((addon) => (
                              <p key={addon.id} className="truncate text-xs text-muted-foreground">
                                + {addon.name}
                                {(addon.quantity || 1) > 1 ? ` ×${addon.quantity}` : ''}
                              </p>
                            ))}
                          </div>
                        )}
                        {line.special_instructions && (
                          <p className="mt-0.5 truncate text-xs italic text-muted-foreground">
                            {line.special_instructions}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onRemoveDraftLine(line.id)}
                          aria-label={tCommon('removeItem')}
                          className="rounded-md p-1 text-muted-foreground hover:text-red-500 disabled:opacity-50"
                        >
                          <Trash2 size={14} />
                        </button>
                        <span className="text-xs font-semibold tabular-nums text-foreground">
                          <Ltr>{formatPrice(lineTotal)}</Ltr>
                        </span>
                      </div>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onChangeQty(line.id, -1)}
                          className="rounded-md border border-border bg-background p-1.5 disabled:opacity-50"
                        >
                          <Minus size={13} />
                        </button>
                        <span className="w-6 text-center text-sm font-semibold tabular-nums">
                          <Ltr>{line.quantity}</Ltr>
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onChangeQty(line.id, 1)}
                          className="rounded-md border border-border bg-background p-1.5 disabled:opacity-50"
                        >
                          <Plus size={13} />
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onEditDraftLine(line)}
                        className="flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-700 hover:bg-amber-200 disabled:opacity-50 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/60"
                      >
                        <SquarePen size={12} />
                        {tCommon('edit')}
                      </button>
                    </div>
                  </div>
                );
              })}

              <div className="space-y-1.5 pt-1">
                <textarea
                  value={tableDraft.orderNotes}
                  disabled={busy}
                  onChange={(e) => onOrderNotesChange(e.target.value)}
                  placeholder={tPos('orderNotesPlaceholder')}
                  rows={2}
                  maxLength={200}
                  className="w-full resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
                />
                <div className="flex flex-wrap gap-1">
                  {QUICK_NOTE_KEYS.map((key) => {
                    const label = t(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={busy}
                        onClick={() => onAppendQuickNote(label)}
                        className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:border-brand/50 hover:text-foreground disabled:opacity-50"
                      >
                        + {label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-end text-[10px] text-muted-foreground">
                  <Ltr>{tableDraft.orderNotes.length}/200</Ltr>
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sticky Footer */}
      <div className="shrink-0 space-y-2 border-t border-border pt-2.5">
        <div className="space-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{t('draftTotal')}</span>
            <span className="text-base font-bold tabular-nums text-foreground">
              <Ltr>{formatPrice(draftTotal)}</Ltr>
            </span>
          </div>
          {currentOrder && tableDraft.lines.length > 0 && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('projectedTotal')}</span>
              <span className="font-semibold tabular-nums text-brand dark:text-indigo-300">
                <Ltr>{formatPrice(projectedTotal)}</Ltr>
              </span>
            </div>
          )}
        </div>
        {billPrintingEnabled && tableDraft.lines.length > 0 && onToggleRushPrintBillWithKot && (
          <button
            type="button"
            disabled={busy}
            aria-pressed={rushPrintBillWithKot}
            data-testid="server-ticket-rush-bill-toggle"
            onClick={onToggleRushPrintBillWithKot}
            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
              rushPrintBillWithKot
                ? 'border-amber-500 bg-amber-50 text-amber-800 dark:border-amber-600 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground'
            }`}
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
              <Zap
                size={13}
                className={rushPrintBillWithKot ? 'shrink-0 fill-amber-500 text-amber-500' : 'shrink-0'}
              />
              <span className="truncate">
                {rushPrintBillWithKot ? t('rushBillPrintOnLabel') : t('rushBillPrintOffLabel')}
              </span>
            </span>
            <span
              className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                rushPrintBillWithKot
                  ? 'bg-amber-500 text-white'
                  : 'bg-border/70 text-muted-foreground'
              }`}
            >
              {rushPrintBillWithKot ? t('rushBillModeShort') : t('kotOnlyShort')}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={onSendDraft}
          disabled={
            !selectedTableId ||
            (!isTakeaway && !orderLoaded) ||
            tableDraft.lines.length === 0 ||
            busy
          }
          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand font-semibold text-white transition-colors hover:bg-brand-hover disabled:opacity-50"
        >
          <Send size={17} />
          {sending
            ? t('sending')
            : isTakeaway
              ? t('sendTakeawayOrder')
              : currentOrder
                ? t('addToOrder')
                : t('sendToKitchen')}
        </button>
      </div>
    </div>
  );
}
