'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Lock, LockOpen, Printer } from 'lucide-react';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import type { DayShiftDetail, DayShiftsSummary } from '@/hooks/useCashClose';

interface DayShiftsBreakdownProps {
  shifts: DayShiftDetail[];
  summary: DayShiftsSummary | null;
  minorFactor: number;
  fmt: (major: number) => string;
  compact?: boolean;
  onCloseOpenShift?: (sessionId: number) => void;
  onPrintShiftClosure?: (closureId: number) => void;
  printingShiftClosureId?: number | null;
  labels: {
    title: string;
    subtitle?: string;
    empty: string;
    aggregatedTotal: string;
    shiftNumber: (num: number) => string;
    statusOpen: string;
    statusClosed: string;
    openedBy: (name: string) => string;
    closedBy: (name: string) => string;
    sales: string;
    net: string;
    bills: string;
    refunds: string;
    openingFloat: string;
    expectedCash: string;
    countedCash: string;
    variance: string;
    payments: string;
    payIn: string;
    payOut: string;
    safeDrop: string;
    closeShiftNow: string;
    printZ?: string;
  };
}

function formatShortTime(ts: string | null): string {
  if (!ts) return '—';
  // Stored timestamps are "YYYY-MM-DD HH:MM:SS" in UTC; show local HH:MM when parseable.
  const iso = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return ts;
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function DayShiftsBreakdown({
  shifts,
  summary,
  minorFactor,
  fmt,
  compact = false,
  onCloseOpenShift,
  onPrintShiftClosure,
  printingShiftClosureId,
  labels,
}: DayShiftsBreakdownProps) {
  const [expandedId, setExpandedId] = useState<number | null>(null);

  if (shifts.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-muted/20 p-3 text-xs text-muted-foreground">
        {labels.empty}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2.5">
        <div>
          <p className="text-xs font-semibold text-foreground">{labels.title}</p>
          {labels.subtitle && !compact && (
            <p className="text-[11px] text-muted-foreground">{labels.subtitle}</p>
          )}
        </div>
        {summary && (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
              {labels.statusClosed}: {summary.closed_shifts}
            </span>
            {summary.open_shifts > 0 && (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-800 dark:text-amber-300">
                {labels.statusOpen}: {summary.open_shifts}
              </span>
            )}
          </span>
        )}
      </div>

      <div className="divide-y divide-border">
        {shifts.map((shift) => {
          const isOpen = shift.status === 'open';
          const isExpanded = expandedId === shift.id;
          const varianceColor =
            shift.variance_cents === null || shift.variance_cents === 0
              ? 'text-foreground'
              : shift.variance_cents < 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-amber-600 dark:text-amber-400';

          return (
            <div key={shift.id} className="p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      isOpen
                        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {isOpen ? <LockOpen size={11} /> : <Lock size={11} />}
                    {labels.shiftNumber(shift.shift_number)}
                    {shift.z_number !== null && (
                      <span className="opacity-80">
                        {' · '}
                        <Ltr>Z#{shift.z_number}</Ltr>
                      </span>
                    )}
                  </span>
                  <span className="text-xs font-medium text-foreground truncate">
                    {labels.openedBy(shift.opened_by_name)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Clock size={11} />
                    <Ltr>
                      {formatShortTime(shift.opened_at)}
                      {shift.closed_at ? ` - ${formatShortTime(shift.closed_at)}` : ''}
                    </Ltr>
                  </span>
                  {isOpen && onCloseOpenShift && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px] border-amber-400 text-amber-800 hover:bg-amber-50 dark:text-amber-200 dark:hover:bg-amber-950/40"
                      onClick={() => onCloseOpenShift(shift.id)}
                    >
                      <Lock size={11} />
                      {labels.closeShiftNow}
                    </Button>
                  )}
                  {!isOpen && shift.closure_id !== null && onPrintShiftClosure && labels.printZ && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px]"
                      disabled={printingShiftClosureId === shift.closure_id}
                      onClick={() => onPrintShiftClosure(shift.closure_id!)}
                      title={labels.printZ}
                    >
                      <Printer size={12} />
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : shift.id)}
                    className="inline-flex items-center justify-center rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-expanded={isExpanded}
                  >
                    {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                </div>
              </div>

              {/* Compact per-shift KPI grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="rounded-lg bg-muted/40 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">{labels.net}</p>
                  <p className="font-semibold text-foreground ltr-island">
                    <Ltr>{fmt(shift.net_collected_cents / minorFactor)}</Ltr>
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {labels.bills}: {shift.bill_count}
                  </p>
                </div>
                <div className="rounded-lg bg-muted/40 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">{labels.expectedCash}</p>
                  <p className="font-semibold text-foreground ltr-island">
                    <Ltr>{fmt(shift.expected_cash_cents / minorFactor)}</Ltr>
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {labels.openingFloat}: <Ltr>{fmt(shift.opening_float_cents / minorFactor)}</Ltr>
                  </p>
                </div>
                <div className="rounded-lg bg-muted/40 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">{labels.countedCash}</p>
                  <p className="font-semibold text-foreground ltr-island">
                    <Ltr>
                      {shift.counted_cash_cents !== null
                        ? fmt(shift.counted_cash_cents / minorFactor)
                        : '—'}
                    </Ltr>
                  </p>
                </div>
                <div className="rounded-lg bg-muted/40 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">{labels.variance}</p>
                  <p className={`font-semibold ltr-island ${varianceColor}`}>
                    <Ltr>
                      {shift.variance_cents !== null
                        ? fmt(shift.variance_cents / minorFactor)
                        : '—'}
                    </Ltr>
                  </p>
                </div>
              </div>

              {/* Expanded full shift details */}
              {isExpanded && (
                <div className="rounded-lg border border-border/70 bg-muted/20 p-2.5 space-y-2 text-xs">
                  {shift.closed_by_name && (
                    <p className="text-[11px] text-muted-foreground">
                      {labels.closedBy(shift.closed_by_name)}
                    </p>
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div>
                      <span className="text-muted-foreground">{labels.sales}: </span>
                      <span className="font-medium">
                        <Ltr>{fmt(shift.gross_collected_cents / minorFactor)}</Ltr>
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">{labels.refunds}: </span>
                      <span className="font-medium">
                        <Ltr>{fmt(shift.refunded_cents / minorFactor)}</Ltr> ({shift.refund_count})
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">{labels.payIn}: </span>
                      <span className="font-medium">
                        <Ltr>{fmt(shift.pay_in_cents / minorFactor)}</Ltr>
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">{labels.payOut}: </span>
                      <span className="font-medium">
                        <Ltr>{fmt(shift.pay_out_cents / minorFactor)}</Ltr>
                      </span>
                    </div>
                  </div>
                  {shift.safe_drop_cents > 0 && (
                    <div className="text-[11px]">
                      <span className="text-muted-foreground">{labels.safeDrop}: </span>
                      <span className="font-medium">
                        <Ltr>{fmt(shift.safe_drop_cents / minorFactor)}</Ltr>
                      </span>
                    </div>
                  )}
                  {shift.payment_methods.length > 0 && (
                    <div>
                      <p className="text-[10px] font-medium text-muted-foreground mb-1">
                        {labels.payments}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {shift.payment_methods.map((pm) => (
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
                    </div>
                  )}
                  {shift.notes && (
                    <p className="text-[11px] text-muted-foreground whitespace-pre-wrap border-t border-border/60 pt-1.5">
                      {shift.notes}
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Aggregated totals across all shifts of the day */}
      {summary && shifts.length > 1 && (
        <div className="border-t-2 border-border bg-muted/50 px-3 py-2.5">
          <p className="text-[11px] font-semibold text-foreground mb-1.5">
            {labels.aggregatedTotal}
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div>
              <span className="block text-[10px] text-muted-foreground">{labels.net}</span>
              <span className="font-bold text-foreground">
                <Ltr>{fmt(summary.total_net_collected_cents / minorFactor)}</Ltr>
              </span>
              <span className="block text-[10px] text-muted-foreground">
                {labels.bills}: {summary.total_bill_count}
              </span>
            </div>
            <div>
              <span className="block text-[10px] text-muted-foreground">{labels.expectedCash}</span>
              <span className="font-bold text-foreground">
                <Ltr>{fmt(summary.total_expected_cash_cents / minorFactor)}</Ltr>
              </span>
            </div>
            <div>
              <span className="block text-[10px] text-muted-foreground">{labels.countedCash}</span>
              <span className="font-bold text-foreground">
                <Ltr>{fmt(summary.total_counted_cash_cents / minorFactor)}</Ltr>
              </span>
            </div>
            <div>
              <span className="block text-[10px] text-muted-foreground">{labels.variance}</span>
              <span
                className={`font-bold ${
                  summary.total_variance_cents === 0
                    ? 'text-foreground'
                    : summary.total_variance_cents < 0
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                <Ltr>{fmt(summary.total_variance_cents / minorFactor)}</Ltr>
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
