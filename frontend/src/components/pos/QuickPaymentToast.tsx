'use client';

import { useState } from 'react';
import toast, { type Toast } from 'react-hot-toast';
import { CheckCircle2, Printer, Send, X } from 'lucide-react';

export interface QuickPaymentToastOptions {
  title: string;
  totalFormatted: string;
  changeLabel?: string;
  changeFormatted?: string | null;
  printLabel: string;
  onPrint?: () => Promise<void> | void;
  whatsappLabel?: string;
  onShareWhatsApp?: () => Promise<void> | void;
  closeLabel: string;
}

function QuickPaymentToastCard({
  toastInstance,
  title,
  totalFormatted,
  changeLabel,
  changeFormatted,
  printLabel,
  onPrint,
  whatsappLabel,
  onShareWhatsApp,
  closeLabel,
}: QuickPaymentToastOptions & { toastInstance: Toast }) {
  const [printing, setPrinting] = useState(false);
  const [sharing, setSharing] = useState(false);

  const handlePrint = async () => {
    if (!onPrint || printing) return;
    setPrinting(true);
    try {
      await onPrint();
    } catch {
      // Callers handle toast errors for printer failures.
    } finally {
      setPrinting(false);
    }
  };

  const handleShare = async () => {
    if (!onShareWhatsApp || sharing) return;
    setSharing(true);
    try {
      await onShareWhatsApp();
    } catch {
      // Callers handle toast errors for WhatsApp failures.
    } finally {
      setSharing(false);
    }
  };

  return (
    <div
      role="status"
      data-testid="quick-payment-toast"
      className={`pointer-events-auto flex w-full max-w-sm flex-col gap-2 rounded-2xl border border-emerald-500/40 bg-card p-3.5 shadow-xl ring-1 ring-emerald-500/15 transition-all dark:border-emerald-400/35 ${
        toastInstance.visible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2'
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={18} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-muted-foreground">{title}</p>
            <p className="text-base font-bold tabular-nums text-foreground">{totalFormatted}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => toast.dismiss(toastInstance.id)}
          aria-label={closeLabel}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X size={14} />
        </button>
      </div>

      {changeFormatted && changeLabel && (
        <div
          data-testid="quick-payment-toast-change"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 py-1.5 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300"
        >
          <span className="text-xs font-semibold">{changeLabel}</span>
          <span className="text-sm font-bold tabular-nums">{changeFormatted}</span>
        </div>
      )}

      {(onPrint || (onShareWhatsApp && whatsappLabel)) && (
        <div className="flex items-center gap-2">
          {onPrint && (
            <button
              type="button"
              data-testid="quick-payment-toast-print"
              disabled={printing}
              onClick={() => void handlePrint()}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <Printer size={13} />
              <span>{printLabel}</span>
            </button>
          )}
          {onShareWhatsApp && whatsappLabel && (
            <button
              type="button"
              data-testid="quick-payment-toast-whatsapp"
              disabled={sharing}
              onClick={() => void handleShare()}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/18 disabled:opacity-50 dark:text-emerald-300"
            >
              <Send size={13} />
              <span>{whatsappLabel}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Shows a non-blocking settlement toast with change returned and instant print/WhatsApp actions. */
export function showQuickPaymentSuccessToast(options: QuickPaymentToastOptions): void {
  if (typeof toast.custom !== 'function') {
    toast.success(options.title);
    return;
  }
  toast.custom((toastInstance) => <QuickPaymentToastCard toastInstance={toastInstance} {...options} />, {
    duration: options.changeFormatted ? 7500 : 5000,
  });
}
