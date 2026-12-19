'use client';

import { useEffect, useState } from 'react';
import type { AxiosInstance } from 'axios';
import { Banknote, CheckCircle2, CreditCard, Loader2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Ltr } from '@/components/layout/Ltr';
import { createPaymentIdempotencyKey } from '@/lib/payment-idempotency';
import { toastApiError } from '@/lib/api-error';
import type { Bill } from '@/lib/types';
import type { PaymentMethodOption } from './types';

interface ServerPaymentModalProps {
  api: AxiosInstance;
  bills: Bill[];
  initialBillId?: number | null;
  formatPrice: (amount: number | string) => string;
  onPaid: (updatedBill: Bill | null, allSettled: boolean) => void;
  onClose: () => void;
}

export function ServerPaymentModal({
  api,
  bills,
  initialBillId = null,
  formatPrice,
  onPaid,
  onClose,
}: ServerPaymentModalProps) {
  const t = useTranslations('serverApp');
  const tPos = useTranslations('pos');
  const tCommon = useTranslations('common');

  const payableBills = bills.filter(
    (b) => b.payment_status !== 'paid' && Number(b.balance ?? b.total ?? 0) > 0,
  );
  const [selectedBillId, setSelectedBillId] = useState<number | null>(() => {
    if (initialBillId && payableBills.some((b) => Number(b.id) === Number(initialBillId))) {
      return Number(initialBillId);
    }
    return payableBills[0] ? Number(payableBills[0].id) : null;
  });
  const activeBill =
    payableBills.find((b) => Number(b.id) === Number(selectedBillId)) || payableBills[0] || null;

  const balance = Number(activeBill?.balance ?? activeBill?.total ?? 0);
  const [method, setMethod] = useState<string>('cash');
  const [customMethodId, setCustomMethodId] = useState<number | null>(null);
  const [customMethods, setCustomMethods] = useState<PaymentMethodOption[]>([]);
  const [amountInput, setAmountInput] = useState<string>(() => (balance > 0 ? String(balance) : ''));
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [syncedBillKey, setSyncedBillKey] = useState<string>(
    `${activeBill?.id ?? ''}:${balance}`,
  );

  const currentBillKey = `${activeBill?.id ?? ''}:${balance}`;
  if (syncedBillKey !== currentBillKey) {
    setSyncedBillKey(currentBillKey);
    setAmountInput(balance > 0 ? String(balance) : '');
    setReference('');
  }

  useEffect(() => {
    let cancelled = false;
    api
      .get('/api/payment-methods')
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res.data?.payment_methods) ? res.data.payment_methods : [];
        setCustomMethods(list.filter((m: PaymentMethodOption) => m.is_active));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);

  const parsedAmount = Number(amountInput);
  const validAmount = Number.isFinite(parsedAmount) && parsedAmount > 0 && parsedAmount <= balance + 1e-6;
  const isCash = method === 'cash' && customMethodId === null;

  const handleSubmit = async () => {
    if (!activeBill || !validAmount || submitting) return;
    setSubmitting(true);
    try {
      const idempotencyKey = `server-app-pay-${activeBill.id}-${createPaymentIdempotencyKey()}`;
      const payload: Record<string, unknown> = {
        method,
        amount: Math.min(parsedAmount, balance),
        ...(customMethodId !== null ? { payment_method_id: customMethodId } : {}),
        ...(reference.trim() ? { transaction_id: reference.trim() } : {}),
      };
      const { data } = await api.post(`/api/bills/${activeBill.id}/payment`, payload, {
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      const updatedBill: Bill | null = data?.bill ?? null;
      const remainingUnpaid = payableBills.filter((b) => {
        if (Number(b.id) === Number(activeBill.id)) {
          return updatedBill ? updatedBill.payment_status !== 'paid' && Number(updatedBill.balance || 0) > 0 : false;
        }
        return true;
      });
      toast.success(t('paymentRecorded'));
      onPaid(updatedBill, remainingUnpaid.length === 0);
    } catch (error) {
      toastApiError(error, t('paymentFailed'), (k) => k);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-foreground">{t('takePayment')}</h2>
            {activeBill && (
              <p className="text-xs text-muted-foreground">
                <Ltr>#{activeBill.bill_number}</Ltr>
                {activeBill.split_label ? ` · ${activeBill.split_label}` : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label={tCommon('close')}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        {payableBills.length === 0 ? (
          <div className="py-8 text-center">
            <CheckCircle2 size={36} className="mx-auto mb-2 text-emerald-500" />
            <p className="text-sm font-medium text-foreground">{t('allBillsPaid')}</p>
            <Button variant="outline" onClick={onClose} className="mt-4">
              {tCommon('close')}
            </Button>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {payableBills.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {payableBills.map((bill) => {
                  const selected = Number(bill.id) === Number(activeBill?.id);
                  return (
                    <button
                      key={bill.id}
                      type="button"
                      disabled={submitting}
                      onClick={() => setSelectedBillId(Number(bill.id))}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                        selected
                          ? 'border-brand bg-brand text-white'
                          : 'border-border bg-muted/40 text-foreground hover:bg-muted'
                      }`}
                    >
                      {bill.split_label || `#${bill.bill_number}`} ·{' '}
                      <Ltr>{formatPrice(bill.balance ?? bill.total ?? 0)}</Ltr>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-center">
              <p className="text-xs text-muted-foreground">{t('amountDue')}</p>
              <p className="mt-0.5 text-2xl font-bold tabular-nums text-foreground">
                <Ltr>{formatPrice(balance)}</Ltr>
              </p>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                {t('paymentMethodLabel')}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setMethod('cash');
                    setCustomMethodId(null);
                  }}
                  className={`flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-semibold transition-colors ${
                    isCash
                      ? 'border-brand bg-brand-light text-brand dark:bg-[var(--color-brand-light)] dark:text-indigo-300'
                      : 'border-border bg-background text-foreground hover:bg-muted'
                  }`}
                >
                  <Banknote size={16} />
                  {tPos('methodCash')}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setMethod('card');
                    setCustomMethodId(null);
                  }}
                  className={`flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-semibold transition-colors ${
                    method === 'card' && customMethodId === null
                      ? 'border-brand bg-brand-light text-brand dark:bg-[var(--color-brand-light)] dark:text-indigo-300'
                      : 'border-border bg-background text-foreground hover:bg-muted'
                  }`}
                >
                  <CreditCard size={16} />
                  {tPos('methodCard')}
                </button>
                {customMethods.map((cm) => {
                  const selected = customMethodId === cm.id;
                  return (
                    <button
                      key={cm.id}
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setMethod(cm.name);
                        setCustomMethodId(cm.id);
                      }}
                      className={`flex h-11 items-center justify-center rounded-xl border px-2 text-sm font-semibold transition-colors ${
                        selected
                          ? 'border-brand bg-brand-light text-brand dark:bg-[var(--color-brand-light)] dark:text-indigo-300'
                          : 'border-border bg-background text-foreground hover:bg-muted'
                      }`}
                    >
                      <span className="truncate">{cm.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-muted-foreground">
                  {t('paymentAmountLabel')}
                </label>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setAmountInput(String(balance))}
                  className="text-xs font-semibold text-brand hover:underline"
                >
                  {t('exactAmount')}
                </button>
              </div>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                max={balance}
                dir="ltr"
                disabled={submitting}
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                className="h-11 w-full rounded-lg border border-border bg-background px-3 text-center text-base font-bold tabular-nums text-foreground focus:border-brand focus:outline-none disabled:opacity-50"
              />
            </div>

            {!isCash && (
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t('paymentRefPlaceholder')}
                </label>
                <input
                  type="text"
                  maxLength={64}
                  dir="ltr"
                  disabled={submitting}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder={t('paymentRefPlaceholder')}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
                />
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <Button variant="outline" disabled={submitting} onClick={onClose} className="flex-1">
                {tCommon('cancel')}
              </Button>
              <Button
                disabled={!validAmount || submitting}
                onClick={handleSubmit}
                className="flex-1 gap-2"
              >
                {submitting && <Loader2 size={16} className="animate-spin" />}
                {submitting ? t('sending') : t('confirmPayment')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
