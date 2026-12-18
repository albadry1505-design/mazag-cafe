'use client';

import { useState } from 'react';
import toast, { type Toast } from 'react-hot-toast';
import { CheckCircle2, Printer, X } from 'lucide-react';

export interface OrderPlacedToastOptions {
  message: string;
  printLabel: string;
  onPrint?: () => Promise<void> | void;
  closeLabel: string;
}

function OrderPlacedToastCard({
  toastInstance,
  message,
  printLabel,
  onPrint,
  closeLabel,
}: OrderPlacedToastOptions & { toastInstance: Toast }) {
  const [printing, setPrinting] = useState(false);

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

  return (
    <div
      role="status"
      data-testid="order-placed-toast"
      className={`pointer-events-auto flex w-full max-w-sm flex-col gap-2 rounded-2xl border border-emerald-500/40 bg-card p-3.5 shadow-xl ring-1 ring-emerald-500/15 transition-all dark:border-emerald-400/35 ${
        toastInstance.visible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2'
      }`}
    >
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={18} />
          </div>
          <p className="text-sm font-semibold text-foreground">{message}</p>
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

      {onPrint && (
        <button
          type="button"
          data-testid="order-placed-toast-print-bar"
          disabled={printing}
          onClick={() => void handlePrint()}
          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-50"
        >
          <Printer size={14} />
          <span>{printLabel}</span>
        </button>
      )}
    </div>
  );
}

export function showOrderPlacedToast(options: OrderPlacedToastOptions): void {
  toast.custom(
    (toastInstance) => <OrderPlacedToastCard toastInstance={toastInstance} {...options} />,
    { duration: 8000 },
  );
}
