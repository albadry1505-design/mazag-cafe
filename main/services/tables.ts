import type { getDatabase } from '../db';

type Database = ReturnType<typeof getDatabase>;

/**
 * Checks whether a table still has any non-terminal order (`status NOT IN ('completed', 'cancelled')`)
 * or a held order snapshot in `held_orders`.
 */
export function hasTableActiveOrHeldOrder(
  db: Database,
  tableId: string | number,
): { hasActiveOrder: boolean; hasHeldOrder: boolean } {
  const activeOrder = db
    .prepare(
      "SELECT 1 FROM orders WHERE table_id = ? AND status NOT IN ('completed', 'cancelled') LIMIT 1",
    )
    .get(tableId);
  const heldOrder = db.prepare('SELECT 1 FROM held_orders WHERE table_id = ? LIMIT 1').get(tableId);
  return {
    hasActiveOrder: Boolean(activeOrder),
    hasHeldOrder: Boolean(heldOrder),
  };
}

/**
 * Reconciles a table's persisted status when an order completes, cancels, moves, or releases hold:
 * retains `'occupied'` when another active order remains on the table, `'held'` when a held order
 * remains, and sets `fallbackStatus` (default `'available'`) only when the table is clear.
 */
export function syncTableStatusFromOrders(
  db: Database,
  tableId: string | number | null | undefined,
  timestamp: string,
  fallbackStatus: 'available' | 'cleaning' = 'available',
): string | null {
  if (tableId === null || tableId === undefined || tableId === '') return null;
  const { hasActiveOrder, hasHeldOrder } = hasTableActiveOrHeldOrder(db, tableId);
  const targetStatus = hasActiveOrder ? 'occupied' : hasHeldOrder ? 'held' : fallbackStatus;
  db.prepare('UPDATE tables SET status = ?, updated_at = ? WHERE id = ?').run(
    targetStatus,
    timestamp,
    tableId,
  );
  return targetStatus;
}
