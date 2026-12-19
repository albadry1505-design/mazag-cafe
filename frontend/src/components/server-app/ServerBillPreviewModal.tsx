'use client';

import { Printer, Users, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Ltr } from '@/components/layout/Ltr';
import { formatItemHeading } from '@/lib/printer/item-heading';
import { receiptChargeLines } from '@/lib/charges';
import { isDisplayableOrderItem, type ServerOrder } from './types';

interface ServerBillPreviewModalProps {
  order: ServerOrder;
  tableName?: string | null;
  formatPrice: (amount: number | string) => string;
  canPrintBill: boolean;
  printing?: boolean;
  onPrintBill?: () => void;
  onClose: () => void;
}

export function ServerBillPreviewModal({
  order,
  tableName,
  formatPrice,
  canPrintBill,
  printing = false,
  onPrintBill,
  onClose,
}: ServerBillPreviewModalProps) {
  const t = useTranslations('serverApp');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');

  const items = (order.items || []).filter(isDisplayableOrderItem);
  const subtotal = Number(order.subtotal || 0);
  const discount = Number(order.discount_amount || 0);
  const deliveryCharge = Number(order.delivery_charge || 0);
  const serviceCharge = Number(order.service_charge || 0);
  const packagingCharge = Number(order.packaging_charge || 0);
  const tax = Number(order.tax_amount || 0);
  const total = Number(order.total || 0);
  const roundOff = Number(order.round_off || 0);
  const customCharges = receiptChargeLines(order.charges_breakdown);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <h2 className="text-base font-bold text-foreground">{t('billPreviewTitle')}</h2>
            <p className="text-xs text-muted-foreground">
              <Ltr>#{order.order_number}</Ltr>
              {tableName ? ` · ${t('tableLabel', { name: tableName })}` : ''}
              {order.guest_count ? (
                <span className="ms-2 inline-flex items-center gap-1">
                  <Users size={11} />
                  <Ltr>{order.guest_count}</Ltr>
                </span>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tCommon('close')}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3">
          {order.customer?.name && (
            <p className="mb-3 rounded-lg bg-muted/50 px-3 py-2 text-xs text-foreground">
              <span className="font-semibold">{order.customer.name}</span>
              {order.customer.phone && (
                <span className="ms-2 text-muted-foreground">
                  <Ltr>{order.customer.phone}</Ltr>
                </span>
              )}
            </p>
          )}

          <div className="space-y-2.5">
            {items.map((item) => (
              <div key={item.id} className="border-b border-dashed border-border/70 pb-2 last:border-0">
                <div className="flex items-start justify-between gap-2 text-sm">
                  <span className="min-w-0 flex-1 font-medium text-foreground">
                    <Ltr>{item.quantity}</Ltr> ×{' '}
                    {formatItemHeading(item.product_name, item.variant_selection)}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-foreground">
                    <Ltr>{formatPrice(item.total ?? item.subtotal ?? 0)}</Ltr>
                  </span>
                </div>
                {item.addons && item.addons.length > 0 && (
                  <p className="mt-0.5 ps-4 text-xs text-muted-foreground">
                    {item.addons
                      .map(
                        (a) =>
                          `+ ${a.name || a.addon_name || ''}${(a.quantity || 1) > 1 ? ` ×${a.quantity}` : ''}`,
                      )
                      .join(' · ')}
                  </p>
                )}
                {item.special_instructions && (
                  <p className="mt-0.5 ps-4 text-xs italic text-muted-foreground">
                    {item.special_instructions}
                  </p>
                )}
              </div>
            ))}
          </div>

          <div className="mt-4 space-y-1.5 border-t border-border pt-3 text-sm">
            <div className="flex justify-between text-muted-foreground">
              <span>{t('orderSlipSubtotal')}</span>
              <span className="tabular-nums text-foreground">
                <Ltr>{formatPrice(subtotal)}</Ltr>
              </span>
            </div>
            {discount > 0 && (
              <div className="flex justify-between font-medium text-emerald-600 dark:text-emerald-400">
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
            {customCharges.map((charge) => (
              <div key={charge.id} className="flex justify-between text-muted-foreground">
                <span>{charge.name}</span>
                <span className="tabular-nums text-foreground">
                  <Ltr>{formatPrice(charge.amount)}</Ltr>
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
            {roundOff !== 0 && (
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>{tPos('roundOff')}</span>
                <span className="tabular-nums text-foreground">
                  <Ltr>{formatPrice(roundOff)}</Ltr>
                </span>
              </div>
            )}
            <div className="flex justify-between border-t border-border pt-2 text-lg font-bold text-foreground">
              <span>{t('orderSlipTotal')}</span>
              <span className="tabular-nums">
                <Ltr>{formatPrice(total)}</Ltr>
              </span>
            </div>
          </div>
        </div>

        <div className="flex gap-2 border-t border-border px-4 py-3">
          <Button variant="outline" onClick={onClose} className="flex-1">
            {tCommon('close')}
          </Button>
          {canPrintBill && onPrintBill && (
            <Button disabled={printing} onClick={onPrintBill} className="flex-1 gap-2">
              <Printer size={16} />
              {printing ? t('printingBill') : t('printCheck')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
