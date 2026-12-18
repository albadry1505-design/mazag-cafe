import api, { createOperationReference, operationHeaders } from '@/lib/api';
import { classifyOrderRequestFailure } from '@/lib/order-attempt';
import { createPaymentIdempotencyKey } from '@/lib/payment-idempotency';
import type { Bill } from '@/lib/types';

export type QuickCashBillResult =
  | {
      ok: true;
      bill: Bill;
      loyaltyPointsEarned: number;
    }
  | {
      ok: false;
      fallbackToModal: boolean;
      bill: Bill | null;
      reasonCode?: string | null;
      displayCode?: string | null;
      error?: unknown;
    };

/**
 * Generates (or reuses) a payable bill for an existing order and settles its
 * remaining balance in full with Cash via a single idempotent payment call.
 *
 * When the backend rejects payment due to a gate or validation rule (such as
 * `KITCHEN_ITEMS_UNDELIVERED` or `cash_session_required`), returns
 * `fallbackToModal: true` with the bill so the caller can open `PaymentModal`.
 */
export async function quickPayExistingOrderWithCash(params: {
  orderId: number;
  existingBill?: Bill | null;
  customerId?: string | number | null;
  headers?: Record<string, string>;
}): Promise<QuickCashBillResult> {
  const { orderId, existingBill, customerId, headers } = params;
  const operationId = createOperationReference();

  let targetBill: Bill | null =
    existingBill && existingBill.payment_status !== 'paid' && !existingBill.split_group_id
      ? existingBill
      : null;

  if (!targetBill) {
    try {
      const { data } = await api.post(
        '/bills/generate',
        { order_id: orderId },
        {
          headers: {
            ...headers,
            ...operationHeaders(operationId),
          },
        },
      );
      targetBill = (data?.bill as Bill) ?? null;
    } catch (error) {
      return {
        ok: false,
        fallbackToModal: false,
        bill: null,
        error,
      };
    }
  }

  if (!targetBill) {
    return {
      ok: false,
      fallbackToModal: false,
      bill: null,
    };
  }

  const effectiveCustomerId = targetBill.customer_id ?? customerId ?? null;
  const paymentKey = createPaymentIdempotencyKey();

  try {
    const res = await api.post(
      `/bills/${targetBill.id}/payment`,
      {
        method: 'cash',
        ...(effectiveCustomerId != null ? { customer_id: effectiveCustomerId } : {}),
      },
      {
        headers: {
          ...headers,
          'Idempotency-Key': paymentKey,
          ...operationHeaders(operationId),
        },
      },
    );
    const paidBill = (res.data?.bill as Bill | undefined) ?? null;
    if (paidBill && paidBill.payment_status === 'paid') {
      return {
        ok: true,
        bill: paidBill,
        loyaltyPointsEarned: res.data?.loyaltyPointsEarned > 0 ? res.data.loyaltyPointsEarned : 0,
      };
    }
    return {
      ok: false,
      fallbackToModal: true,
      bill: paidBill ?? targetBill,
    };
  } catch (error) {
    const failure = classifyOrderRequestFailure(error, {
      operation: 'payment.create',
      correlationId: operationId || '',
    });
    const fallbackToModal = Boolean(
      targetBill &&
      ((failure.trusted && failure.outcome === 'not_applied') ||
        failure.displayCode === 'kitchen_undelivered' ||
        failure.displayCode === 'cash_session_required' ||
        failure.reasonCode === 'payment.invalid'),
    );
    return {
      ok: false,
      fallbackToModal,
      bill: targetBill,
      reasonCode: failure.reasonCode,
      displayCode: failure.displayCode,
      error,
    };
  }
}
