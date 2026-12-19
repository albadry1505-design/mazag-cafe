'use client';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Loader2, Lock, Printer, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { CashSessionModel } from '@/hooks/useCashSession';

/** Shift-close ("Cerrar turno") modal. Pure view over useCashSession:
 *  count form with live expected + variance preview, then the immutable
 *  result with a print button. */
export function ShiftCloseModal({ model }: { model: CashSessionModel }) {
  const {
    closeModalOpen,
    setCloseModalOpen,
    session,
    activeSession,
    openSessions = [],
    selectedSessionId,
    setSelectedSessionId,
    countedInput,
    setCountedInput,
    notesInput = '',
    setNotesInput,
    submitting,
    submitError,
    closedResult,
    setClosedResult,
    printing,
    variancePreviewCents,
    minorFactor,
    fmt,
    t,
    tCommon,
    closeShift,
    printClosure,
    setSubmitError,
    closePreview,
    setClosePreview,
  } = model;
  const targetSession = activeSession ?? session;
  const tPos = useTranslations('pos');
  const unpaidInShiftCount =
    closePreview?.unpaid_in_shift.count ?? closePreview?.unpaid_in_shift.bill_count ?? 0;
  const unpaidInShiftSample = closePreview?.unpaid_in_shift.sample ?? [];
  const unpaidPendingCents = closePreview?.unpaid_in_shift.pending_cents ?? 0;
  // Tracks the first successful print so retries carry the REPRINT banner
  // (same pattern as day close: the backend derives the marker solely from
  // the client flag, and the closure row is never mutated server-side).
  const [hasPrinted, setHasPrinted] = useState(false);
  const closeModal = (next: boolean) => {
    if (!next && submitting) return;
    if (!next) {
      setClosedResult(null);
      setSubmitError(null);
      setCountedInput('');
      setNotesInput?.('');
      setSelectedSessionId(null);
      setClosePreview(null);
      setHasPrinted(false);
    }
    setCloseModalOpen(next);
  };
  const previewSummary = closePreview?.summary ?? null;
  return (
    <Dialog open={closeModalOpen} onOpenChange={closeModal}>
      <DialogContent
        className="sm:max-w-lg max-h-[90vh] flex flex-col"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Lock size={18} className="text-foreground" />
            {t('closeShiftSession')}
          </DialogTitle>
          <DialogDescription>{t('zReport')}</DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto space-y-4">
          {submitError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}
          {!closedResult && targetSession && (
            <>
              {openSessions.length > 1 && (
                <div>
                  <label
                    htmlFor="shift-close-target-session"
                    className="block text-sm text-muted-foreground mb-1"
                  >
                    {tPos('selectOpenShift')}
                  </label>
                  <select
                    id="shift-close-target-session"
                    value={selectedSessionId ?? targetSession.id}
                    onChange={(e) => {
                      const nextId = Number(e.target.value);
                      if (Number.isInteger(nextId) && nextId > 0) {
                        setSelectedSessionId(nextId);
                        setSubmitError(null);
                        setClosePreview(null);
                      }
                    }}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  >
                    {openSessions.map((openShift) => (
                      <option key={openShift.id} value={openShift.id}>
                        #{openShift.id} - {openShift.opened_by_name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {unpaidInShiftCount > 0 && (
                <div
                  role="status"
                  data-testid="shift-close-unpaid-warning"
                  className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-700" />
                    <div className="space-y-1">
                      <p className="font-medium">
                        {tPos('shiftCloseUnpaidWarningTitle', { count: unpaidInShiftCount })}
                      </p>
                      <p className="text-xs text-amber-800">
                        {tPos('shiftCloseUnpaidWarningHint')}{' '}
                        <span className="font-semibold">
                          <Ltr>{fmt(unpaidPendingCents / minorFactor)}</Ltr>
                        </span>
                      </p>
                    </div>
                  </div>
                  {unpaidInShiftSample.length > 0 && (
                    <ul className="space-y-1 border-t border-amber-200 pt-2 text-xs text-amber-900">
                      {unpaidInShiftSample.map((item) => (
                        <li key={item.bill_id} className="flex items-center justify-between">
                          <span>#{item.order_number || item.bill_number}</span>
                          <span className="font-medium">
                            <Ltr>{fmt(item.balance_cents / minorFactor)}</Ltr>
                          </span>
                        </li>
                      ))}
                      {unpaidInShiftCount > unpaidInShiftSample.length && (
                        <li className="text-amber-800">
                          {tPos('shiftCloseUnpaidMoreCount', {
                            count: unpaidInShiftCount - unpaidInShiftSample.length,
                          })}
                        </li>
                      )}
                    </ul>
                  )}
                </div>
              )}
              {previewSummary && (
                <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2.5 text-xs">
                  <p className="font-semibold text-foreground">{t('shiftSummaryTitle')}</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <div className="rounded-md bg-background/80 border border-border/60 p-2">
                      <p className="text-[11px] text-muted-foreground">{t('shiftDetailsNet')}</p>
                      <p className="font-semibold text-foreground">
                        <Ltr>{fmt(previewSummary.net_collected_cents / minorFactor)}</Ltr>
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {t('billsCount', { count: previewSummary.bill_count })}
                      </p>
                    </div>
                    <div className="rounded-md bg-background/80 border border-border/60 p-2">
                      <p className="text-[11px] text-muted-foreground">{t('openingFloat')}</p>
                      <p className="font-semibold text-foreground">
                        <Ltr>{fmt(previewSummary.opening_float_cents / minorFactor)}</Ltr>
                      </p>
                    </div>
                    <div className="rounded-md bg-background/80 border border-border/60 p-2">
                      <p className="text-[11px] text-muted-foreground">{t('refunds')}</p>
                      <p className="font-semibold text-foreground">
                        <Ltr>{fmt(previewSummary.refunded_cents / minorFactor)}</Ltr>
                      </p>
                    </div>
                  </div>
                  {(previewSummary.pay_in_cents > 0 ||
                    previewSummary.pay_out_cents > 0 ||
                    previewSummary.safe_drop_cents > 0) && (
                    <div className="grid grid-cols-3 gap-2 pt-1 border-t border-border/60">
                      <div>
                        <span className="text-muted-foreground">{t('payIn')}: </span>
                        <span className="font-medium">
                          <Ltr>{fmt(previewSummary.pay_in_cents / minorFactor)}</Ltr>
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">{t('payOut')}: </span>
                        <span className="font-medium">
                          <Ltr>{fmt(previewSummary.pay_out_cents / minorFactor)}</Ltr>
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">{t('safeDrop')}: </span>
                        <span className="font-medium">
                          <Ltr>{fmt(previewSummary.safe_drop_cents / minorFactor)}</Ltr>
                        </span>
                      </div>
                    </div>
                  )}
                  {previewSummary.payment_methods.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1 border-t border-border/60">
                      {previewSummary.payment_methods.map((pm) => (
                        <span
                          key={pm.method}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px]"
                        >
                          <span>{pm.method}</span>
                          <span className="font-semibold">
                            <Ltr>{fmt(pm.total_cents / minorFactor)}</Ltr>
                          </span>
                          <span className="text-muted-foreground">×{pm.count}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{t('expectedCash')}</span>
                <span className="font-semibold text-foreground">
                  <Ltr>{fmt(targetSession.expected_cash_cents / minorFactor)}</Ltr>
                </span>
              </div>
              <div>
                <label
                  htmlFor="shift-counted-cash"
                  className="block text-sm text-muted-foreground mb-1"
                >
                  {t('countedCash')}
                </label>
                <input
                  id="shift-counted-cash"
                  type="number"
                  min="0"
                  inputMode="decimal"
                  value={countedInput}
                  onChange={(e) => setCountedInput(e.target.value)}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-foreground"
                  placeholder="0"
                />
              </div>
              {setNotesInput && (
                <div>
                  <label
                    htmlFor="shift-close-notes"
                    className="block text-sm text-muted-foreground mb-1"
                  >
                    {t('closureNotes')}
                  </label>
                  <textarea
                    id="shift-close-notes"
                    rows={2}
                    maxLength={500}
                    value={notesInput}
                    onChange={(e) => setNotesInput(e.target.value)}
                    placeholder={t('shiftNotesPlaceholder')}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground resize-none"
                  />
                </div>
              )}
              {variancePreviewCents !== null && (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{t('variance')}</span>
                  <span className="font-semibold text-foreground">
                    <Ltr>{fmt(variancePreviewCents / minorFactor)}</Ltr>
                  </span>
                </div>
              )}
            </>
          )}
          {closedResult && (
            <div className="space-y-3 text-sm">
              <div className="flex items-center gap-2 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-emerald-800 dark:text-emerald-200">
                <CheckCircle2 size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="font-medium">
                  {t('shiftClosed')}
                  {closedResult.z_number ? ` · Z #${closedResult.z_number}` : ''}
                </span>
              </div>
              {typeof closedResult.net_collected_cents === 'number' && (
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-border p-2.5 bg-muted/30">
                    <p className="text-muted-foreground">{t('shiftDetailsNet')}</p>
                    <p className="text-base font-semibold text-foreground">
                      <Ltr>{fmt(closedResult.net_collected_cents / minorFactor)}</Ltr>
                    </p>
                    {typeof closedResult.bill_count === 'number' && (
                      <p className="text-[11px] text-muted-foreground">
                        {t('billsCount', { count: closedResult.bill_count })}
                      </p>
                    )}
                  </div>
                  <div className="rounded-lg border border-border p-2.5 bg-muted/30">
                    <p className="text-muted-foreground">{t('openingFloat')}</p>
                    <p className="text-base font-semibold text-foreground">
                      <Ltr>{fmt((closedResult.opening_float_cents ?? 0) / minorFactor)}</Ltr>
                    </p>
                  </div>
                </div>
              )}
              {Array.isArray(closedResult.payment_methods) &&
                closedResult.payment_methods.length > 0 && (
                  <div className="rounded-lg border border-border p-2.5 space-y-1.5 text-xs">
                    <p className="font-medium text-muted-foreground">{t('ticketSectionPayments')}</p>
                    {closedResult.payment_methods.map((pm) => (
                      <div key={pm.method} className="flex items-center justify-between">
                        <span>{pm.method}</span>
                        <span className="font-medium">
                          <Ltr>{fmt(pm.total_cents / minorFactor)}</Ltr>
                          <span className="ms-1.5 text-muted-foreground">×{pm.count}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              <div className="space-y-2 rounded-lg border border-border p-3 bg-muted/20">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t('expectedCash')}</span>
                  <span className="font-semibold text-foreground">
                    <Ltr>{fmt(closedResult.expected_cash_cents / minorFactor)}</Ltr>
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t('countedCash')}</span>
                  <span className="font-semibold text-foreground">
                    <Ltr>{fmt(closedResult.counted_cash_cents / minorFactor)}</Ltr>
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-border pt-2">
                  <span className="text-muted-foreground">{t('variance')}</span>
                  <span
                    className={`font-semibold ${
                      closedResult.variance_cents === 0
                        ? 'text-foreground'
                        : closedResult.variance_cents < 0
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    <Ltr>{fmt(closedResult.variance_cents / minorFactor)}</Ltr>
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
        <DialogFooter>
          {closedResult ? (
            <>
              <Button variant="outline" onClick={() => closeModal(false)} disabled={printing}>
                {tCommon('close')}
              </Button>
              <Button
                onClick={async () => {
                  if (!closedResult) return;
                  const ok = await printClosure(closedResult.closure_id, hasPrinted);
                  if (ok) setHasPrinted(true);
                }}
                disabled={printing}
              >
                {printing ? <Loader2 size={16} className="animate-spin" /> : <Printer size={16} />}
                {t(hasPrinted ? 'reprintZ' : 'printZReport')}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => closeModal(false)} disabled={submitting}>
                {tCommon('cancel')}
              </Button>
              <Button onClick={closeShift} disabled={submitting || !targetSession}>
                {submitting && <Loader2 size={16} className="animate-spin" />}
                {t('closeShiftSession')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
