'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  LockOpen,
  Printer,
  X,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Ltr } from '@/components/layout/Ltr';
import { DayShiftsBreakdown } from '@/components/dashboard/DayShiftsBreakdown';
import {
  CashCloseTicketPreview,
  type CashCloseTicketPreviewProps,
} from '@/components/dashboard/CashCloseTicketPreview';
import type { BusinessDayModel } from '@/hooks/useBusinessDay';

function formatLocalDateTime(ts: string | null | undefined): string {
  if (!ts) return '—';
  const iso = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return ts;
  return parsed.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function BusinessDayModal({
  model,
  onCloseBlockingShift,
}: {
  model: BusinessDayModel;
  onCloseBlockingShift?: (sessionId: number) => void;
}) {
  const {
    currentDay,
    latestClosedDay,
    viewedClosedDay,
    modalOpen,
    setModalOpen,
    modalMode,
    setModalMode,
    setViewedClosedDay,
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
    countedValid,
    variancePreviewCents,
    minorFactor,
    fmt,
    unitAdapter,
    t,
    tCommon,
    openDay,
    closeDay,
    printClosure,
  } = model;
  const tPos = useTranslations('pos');

  const blockingShift = currentDay?.openShifts?.[0] ?? null;
  const activeClosedDay = viewedClosedDay ?? latestClosedDay;
  const closedZ = activeClosedDay?.zReport ?? null;

  const shiftsToShow =
    modalMode === 'closed-view'
      ? (activeClosedDay?.dayShifts ?? [])
      : (currentDay?.dayShifts ?? []);
  const shiftsSummaryToShow =
    modalMode === 'closed-view'
      ? (activeClosedDay?.dayShiftsSummary ?? null)
      : (currentDay?.dayShiftsSummary ?? null);

  const shiftBreakdownLabels = {
    title: t('dayShiftsTitle', { count: shiftsToShow.length }),
    subtitle: t('dayShiftsSubtitle'),
    empty: t('dayShiftsEmpty'),
    aggregatedTotal: t('dayShiftsAggregatedTotal', { count: shiftsToShow.length }),
    shiftNumber: (num: number) => t('shiftNumberLabel', { number: num }),
    statusOpen: t('shiftStatusOpen'),
    statusClosed: t('shiftStatusClosed'),
    openedBy: (name: string) => t('shiftOpenedBy', { name }),
    closedBy: (name: string) => t('shiftClosedBy', { name }),
    sales: t('shiftDetailsSales'),
    net: t('shiftDetailsNet'),
    bills: t('shiftDetailsBills'),
    refunds: t('shiftDetailsRefunds'),
    openingFloat: t('shiftDetailsFloat'),
    expectedCash: t('shiftDetailsExpected'),
    countedCash: t('shiftDetailsCounted'),
    variance: t('shiftDetailsVariance'),
    payments: t('ticketSectionPayments'),
    payIn: t('payIn'),
    payOut: t('payOut'),
    safeDrop: t('safeDrop'),
    closeShiftNow: t('closeOpenShiftNow'),
  };

  return (
    <Dialog
      open={modalOpen}
      onOpenChange={(next) => {
        if (!next && submitting) return;
        setModalOpen(next);
      }}
    >
      <DialogContent
        className="sm:max-w-2xl max-h-[90vh] flex flex-col"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {modalMode === 'open' ? (
              <>
                <LockOpen size={18} className="text-emerald-600 dark:text-emerald-400" />
                {t('openBusinessDay')}
              </>
            ) : modalMode === 'closed-view' ? (
              <>
                <CheckCircle2 size={18} className="text-emerald-600 dark:text-emerald-400" />
                {t('dayCloseReportTitle')}
                {activeClosedDay && (
                  <span className="ms-1 text-sm font-normal text-muted-foreground">
                    ({t('businessDayNumberLabel', { number: activeClosedDay.day_number })})
                  </span>
                )}
              </>
            ) : (
              <>
                <Lock size={18} className="text-foreground" />
                {currentDay
                  ? t('closeBusinessDayAction', { number: currentDay.day_number })
                  : t('closeShift')}
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {modalMode === 'open'
              ? t('openBusinessDayHint')
              : modalMode === 'closed-view'
                ? t('zReport')
                : currentDay
                  ? t('businessDayOpenSince', {
                      time: formatLocalDateTime(currentDay.opened_at),
                      name: currentDay.opened_by_name,
                    })
                  : t('xReport')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4">
          {submitError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          {/* ── Mode 1: Open New Business Day ── */}
          {modalMode === 'open' && (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="business-day-opening-float"
                  className="block text-sm text-muted-foreground mb-1"
                >
                  {t('openingFloat')}
                </label>
                <input
                  id="business-day-opening-float"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={unitAdapter.step}
                  value={floatInput}
                  onChange={(e) => setFloatInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30"
                />
              </div>
              <div>
                <label
                  htmlFor="business-day-open-notes"
                  className="block text-sm text-muted-foreground mb-1"
                >
                  {t('closureNotes')}
                </label>
                <textarea
                  id="business-day-open-notes"
                  rows={2}
                  maxLength={500}
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  placeholder={t('dayCloseNotesPlaceholder')}
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30 resize-none"
                />
              </div>
              {latestClosedDay && latestClosedDay.zReport && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setViewedClosedDay(latestClosedDay);
                      setModalMode('closed-view');
                    }}
                    className="text-xs font-medium text-brand hover:underline"
                  >
                    {t('viewLastClosedDay', { number: latestClosedDay.day_number })}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ── Mode 2: Close Active Business Day ── */}
          {modalMode === 'close' && currentDay && currentDay.live && (
            <div className="space-y-3">
              {blockingShift && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-200"
                >
                  <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
                  <div className="space-y-2 flex-1">
                    <p className="font-medium">{tPos('dayCloseBlockedByOpenShiftTitle')}</p>
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      {tPos('dayCloseBlockedByOpenShiftHint', {
                        id: blockingShift.id,
                        name: blockingShift.opened_by_name,
                      })}
                    </p>
                    {onCloseBlockingShift && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 border-amber-400 bg-white/80 dark:bg-amber-950/60"
                        onClick={() => onCloseBlockingShift(blockingShift.id)}
                      >
                        <Lock size={13} />
                        {t('closeOpenShiftNow')}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {currentDay.unpaidOrders && currentDay.unpaidOrders.count > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <p className="font-medium">
                      {t('dayCloseUnpaidWarningTitle', { count: currentDay.unpaidOrders.count })}
                    </p>
                    <p className="text-amber-800 dark:text-amber-300 mt-0.5">
                      {t('dayCloseUnpaidWarningHint', {
                        amount: fmt(currentDay.unpaidOrders.pending_cents / minorFactor),
                      })}
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="rounded-lg border border-border p-3 bg-muted/40">
                  <p className="text-xs text-muted-foreground">{t('xReportSales')}</p>
                  <p className="text-lg font-semibold text-foreground ltr-island">
                    <Ltr>{fmt(currentDay.live.net_collected_cents / minorFactor)}</Ltr>
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {t('billsCount', { count: currentDay.live.bill_count })}
                  </p>
                </div>
                <div className="rounded-lg border border-border p-3 bg-muted/40">
                  <p className="text-xs text-muted-foreground">{t('openingFloat')}</p>
                  <p className="text-lg font-semibold text-foreground ltr-island">
                    <Ltr>{fmt(currentDay.live.opening_float_cents / minorFactor)}</Ltr>
                  </p>
                </div>
                <div className="rounded-lg border border-border p-3 bg-muted/40 col-span-2 sm:col-span-1">
                  <p className="text-xs text-muted-foreground">{t('expectedCash')}</p>
                  <p className="text-lg font-semibold text-foreground ltr-island">
                    <Ltr>{fmt(expectedCashCents / minorFactor)}</Ltr>
                  </p>
                </div>
              </div>

              <DayShiftsBreakdown
                shifts={shiftsToShow}
                summary={shiftsSummaryToShow}
                minorFactor={minorFactor}
                fmt={fmt}
                compact
                onCloseOpenShift={onCloseBlockingShift}
                labels={shiftBreakdownLabels}
              />

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label
                    htmlFor="business-day-counted-cash"
                    className="block text-sm text-muted-foreground"
                  >
                    {t('countedCash')}
                  </label>
                  {shiftsSummaryToShow && shiftsSummaryToShow.closed_shifts > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setCountedInput(
                          unitAdapter
                            .toDisplay(shiftsSummaryToShow.total_counted_cash_cents / minorFactor)
                            .toString(),
                        )
                      }
                      className="text-xs font-medium text-brand hover:underline"
                    >
                      {t('useShiftsCountedCash', {
                        amount: fmt(shiftsSummaryToShow.total_counted_cash_cents / minorFactor),
                      })}
                    </button>
                  )}
                </div>
                <input
                  id="business-day-counted-cash"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={unitAdapter.step}
                  value={countedInput}
                  onChange={(e) => {
                    setCountedInput(e.target.value);
                    setSubmitError(null);
                  }}
                  placeholder="0"
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30"
                />
                {!countedValid && (
                  <p className="text-xs text-muted-foreground mt-1">{t('enterCountedCashHint')}</p>
                )}
              </div>

              {variancePreviewCents !== null && (
                <div
                  className={`flex items-center justify-between rounded-lg border p-3 text-sm ${
                    variancePreviewCents === 0
                      ? 'border-border bg-muted/40'
                      : variancePreviewCents < 0
                        ? 'border-red-300 dark:border-red-800/40 bg-red-50 dark:bg-red-950/40'
                        : 'border-amber-300 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-950/40'
                  }`}
                >
                  <span className="text-muted-foreground">{t('variance')}</span>
                  <span
                    className={`text-base font-bold ltr-island ${
                      variancePreviewCents === 0
                        ? 'text-foreground'
                        : variancePreviewCents < 0
                          ? 'text-red-700 dark:text-red-300'
                          : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    <Ltr>{fmt(variancePreviewCents / minorFactor)}</Ltr>
                  </span>
                </div>
              )}

              <div>
                <label
                  htmlFor="business-day-close-notes"
                  className="block text-sm text-muted-foreground mb-1"
                >
                  {t('closureNotes')}
                </label>
                <textarea
                  id="business-day-close-notes"
                  rows={2}
                  maxLength={500}
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  placeholder={t('dayCloseNotesPlaceholder')}
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30 resize-none"
                />
              </div>
            </div>
          )}

          {/* ── Mode 3: Closed Day Z Report ── */}
          {modalMode === 'closed-view' && activeClosedDay && closedZ && (
            <div className="space-y-3">
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2.5 text-sm text-emerald-800 dark:text-emerald-200"
              >
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircle2 size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>{t('dayClosedSuccessBanner', { zNumber: closedZ.z_number })}</span>
                </div>
                {!currentDay && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs border-emerald-500/60 bg-white/80 dark:bg-emerald-950/60"
                    onClick={() => {
                      setFloatInput(
                        unitAdapter.toDisplay(closedZ.counted_cash_cents / minorFactor).toString(),
                      );
                      setModalMode('open');
                    }}
                  >
                    <LockOpen size={12} />
                    {t('openBusinessDay')}
                  </Button>
                )}
              </div>

              {shiftsToShow.length > 0 && (
                <DayShiftsBreakdown
                  shifts={shiftsToShow}
                  summary={shiftsSummaryToShow}
                  minorFactor={minorFactor}
                  fmt={fmt}
                  compact
                  labels={shiftBreakdownLabels}
                />
              )}

              <CashCloseTicketPreview
                z={{
                  ...closedZ,
                  tax_components:
                    closedZ.tax_components as CashCloseTicketPreviewProps['z']['tax_components'],
                }}
                minorFactor={minorFactor}
                formatter={fmt}
                labels={{
                  payments: t('ticketSectionPayments'),
                  refunds: t('ticketSectionRefunds'),
                  tax: t('ticketSectionTax'),
                  staff: t('ticketSectionStaff'),
                  operator: t('ticketSectionOperator'),
                  notes: t('ticketSectionNotes'),
                  openingFloat: t('openingFloat'),
                  cashMovements: t('ticketSectionCashMovements'),
                  payIn: t('payIn'),
                  payOut: t('payOut'),
                  safeDrop: t('safeDrop'),
                  expectedCash: t('expectedCash'),
                  countedCash: t('countedCash'),
                  variance: t('variance'),
                  methodCount: (n: number) => t('ticketMethodCount', { count: n }),
                  refundCount: (n: number) => t('ticketRefundCount', { count: n }),
                  noRefunds: t('ticketNoRefunds'),
                  noTax: t('ticketNoTax'),
                  noStaff: t('ticketNoStaff'),
                  billCount: (n: number) => t('billsCount', { count: n }),
                  closedAt: (d: string) => t('ticketClosedAt', { date: d }),
                  footer: t('ticketFooter'),
                }}
              />
            </div>
          )}
        </div>

        <DialogFooter>
          {modalMode === 'open' && (
            <>
              <Button variant="outline" onClick={() => setModalOpen(false)} disabled={submitting}>
                <X size={14} />
                {tCommon('cancel')}
              </Button>
              <Button
                onClick={() => void openDay()}
                disabled={submitting}
                className="bg-emerald-600 text-white hover:bg-emerald-700"
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <LockOpen size={14} />}
                {t('openBusinessDay')}
              </Button>
            </>
          )}

          {modalMode === 'close' && (
            <>
              <Button variant="outline" onClick={() => setModalOpen(false)} disabled={submitting}>
                <X size={14} />
                {tCommon('cancel')}
              </Button>
              <Button
                onClick={() => void closeDay()}
                disabled={submitting || Boolean(blockingShift) || !countedValid}
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Lock size={14} />}
                {currentDay
                  ? t('closeBusinessDayAction', { number: currentDay.day_number })
                  : t('closeShift')}
              </Button>
            </>
          )}

          {modalMode === 'closed-view' && (
            <>
              <Button variant="outline" onClick={() => setModalOpen(false)} disabled={printing}>
                {tCommon('close')}
              </Button>
              {closedZ && (
                <Button
                  onClick={async () => {
                    const ok = await printClosure(closedZ.id, hasPrintedFresh);
                    if (ok) setHasPrintedFresh(true);
                  }}
                  disabled={printing}
                >
                  {printing ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />}
                  {t(hasPrintedFresh ? 'reprintZ' : 'printZReport')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
