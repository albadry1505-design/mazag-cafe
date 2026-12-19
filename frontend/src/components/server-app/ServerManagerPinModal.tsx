'use client';

import { useState } from 'react';
import { Delete, KeyRound, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Ltr } from '@/components/layout/Ltr';

interface ServerManagerPinModalProps {
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  error?: string;
  requireReason?: boolean;
  onConfirm: (payload: { pin: string; reason: string }) => void;
  onClose: () => void;
}

export function ServerManagerPinModal({
  title,
  description,
  confirmLabel,
  busy = false,
  error = '',
  requireReason = false,
  onConfirm,
  onClose,
}: ServerManagerPinModalProps) {
  const t = useTranslations('serverApp');
  const tCommon = useTranslations('common');
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');

  const appendDigit = (digit: string) => {
    setPin((prev) => (prev.length < 6 ? prev + digit : prev));
  };

  const canSubmit = !busy && pin.length >= 4 && (!requireReason || reason.trim().length > 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
              <KeyRound size={18} />
            </div>
            <div>
              <h2 className="text-base font-bold text-foreground">{title}</h2>
              <p className="text-xs text-muted-foreground">{description}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={tCommon('close')}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              {t('voidReasonLabel')}
            </label>
            <input
              type="text"
              maxLength={120}
              disabled={busy}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('voidReasonPlaceholder')}
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                {t('managerPinLabel')}
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                <Ltr>{pin.length}/6</Ltr>
              </span>
            </div>
            <input
              type="password"
              inputMode="numeric"
              pattern="\d*"
              maxLength={6}
              dir="ltr"
              autoFocus
              disabled={busy}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="••••"
              className="h-11 w-full rounded-lg border border-input bg-background px-3 text-center font-mono text-lg tracking-[0.5em] text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
            />
          </div>

          <div className="grid grid-cols-3 gap-2" dir="ltr">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={busy}
                onClick={() => appendDigit(digit)}
                className="h-11 rounded-lg border border-border bg-muted/50 text-base font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-50"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() => setPin('')}
              className="h-11 rounded-lg border border-border bg-muted/50 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              {tCommon('clear')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => appendDigit('0')}
              className="h-11 rounded-lg border border-border bg-muted/50 text-base font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              0
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPin((prev) => prev.slice(0, -1))}
              aria-label={tCommon('delete')}
              className="flex h-11 items-center justify-center rounded-lg border border-border bg-muted/50 text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <Delete size={16} />
            </button>
          </div>

          {error && (
            <p role="alert" className="text-center text-xs font-medium text-destructive">
              {error}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            <Button variant="outline" disabled={busy} onClick={onClose} className="flex-1">
              {tCommon('cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={!canSubmit}
              onClick={() => onConfirm({ pin, reason: reason.trim() })}
              className="flex-1"
            >
              {busy ? t('sending') : confirmLabel}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
