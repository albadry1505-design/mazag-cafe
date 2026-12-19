import type {
  Addon,
  Bill,
  CartItem,
  Product,
  ProductVariant,
  Table,
} from '@/lib/types';
import type { PosCategorySort, PosItemSort } from '@/lib/pos-sort';

export const TAKEAWAY_KEY = '__takeaway__';
const DRAFT_STORAGE_PREFIX = 'flocafe:server-app-drafts:';

export type ServerUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  has_pin?: boolean;
  permission_ids?: string[];
};

export type PinUser = { id: string; name: string; role: string };

export type ServerTable = Omit<Partial<Table>, 'status' | 'is_active'> & {
  id: string;
  name?: string;
  number?: string;
  capacity?: number;
  status?: Table['status'] | string;
  floor?: string | null;
  section?: string | null;
  position_x?: number | null;
  position_y?: number | null;
  is_active?: boolean | number;
  seated_at?: string | null;
  reservation_customer_id?: string | null;
  reservation_customer_name?: string | null;
  reservation_customer_phone?: string | null;
  activeOrder?: ServerOrder | null;
  current_order?: ServerOrder | null;
};

export type ServerOrderItemAddon = {
  id?: string | number;
  addon_id?: string | number;
  addon_group_id?: string | number;
  name?: string;
  addon_name?: string;
  price?: number | string;
  quantity?: number;
};

export type ServerOrderItem = {
  id: number;
  product_id?: string | number | null;
  product_name: string;
  quantity: number;
  status: string;
  unit_price?: number | string;
  subtotal?: number | string;
  tax_amount?: number | string;
  total?: number | string;
  special_instructions?: string | null;
  variant_id?: string | null;
  variant_selection?: unknown;
  addons?: ServerOrderItemAddon[] | null;
  superseded?: boolean | number;
};

export type ServerOrder = {
  id: number;
  order_number: string;
  table_id?: string | null;
  type?: 'dine_in' | 'takeaway' | 'delivery' | 'online';
  status: string;
  subtotal?: number | string;
  discount_amount?: number | string;
  service_charge?: number | string;
  packaging_charge?: number | string;
  delivery_charge?: number | string;
  tax_amount?: number | string;
  charges_breakdown?: string | null;
  round_off?: number | string;
  total?: number | string;
  guest_count?: number | null;
  special_instructions?: string | null;
  created_at?: string;
  updated_at?: string;
  items?: ServerOrderItem[];
  customer?: { id: string | number; name: string; phone?: string | null } | null;
  bill?: Bill | null;
  bills?: Bill[] | null;
};

export type DraftLine = CartItem;

export type CustomerSearchResult = {
  id: string | number;
  name: string;
  phone?: string | null;
};

export type TableDraft = {
  lines: DraftLine[];
  orderNotes: string;
  customerName: string;
  customerPhone: string;
  customerMatch: { id: string; name: string } | null;
  guestCount: number;
  heldOrderId: string | null;
};

export type HeldOrderSummary = {
  id: string;
  tableId: string;
  items: DraftLine[];
  customerId: string | number | null;
  guestCount: number;
  orderNotes: string;
  heldAt?: string;
};

export type ServerAppInfo = {
  country: string;
  currency: string;
  currency_symbol: string;
  currency_position: 'prefix' | 'suffix';
  currency_fraction_digits: number;
  kds_enabled?: boolean;
  bill_printing_enabled?: boolean;
  split_checks_enabled?: boolean;
  category_sort?: PosCategorySort;
  item_sort?: PosItemSort;
};

export type SendSnapshot = {
  tableId: string;
  requestTableId?: string;
  tableName: string | undefined;
  isTakeaway: boolean;
  orderId: number | null;
  orderCustomer: ServerOrder['customer'] | null;
  existingItemIds: Set<number>;
  draftLines: DraftLine[];
  customerId: string | null;
  customerName: string;
  customerPhone: string;
  orderNotes: string;
  guestCount: number;
  heldOrderId: string | null;
  printBillWithKot: boolean;
};

export type TableFilter = 'all' | 'ready' | 'occupied' | 'available' | 'reserved_cleaning' | 'draft';

export type PaymentMethodOption = {
  id: number;
  name: string;
  is_active: boolean;
};

export type ServerBill = Bill;
export type ServerProduct = Product;
export type ServerAddon = Addon;
export type ServerVariant = ProductVariant;

export function emptyTableDraft(): TableDraft {
  return {
    lines: [],
    orderNotes: '',
    customerName: '',
    customerPhone: '',
    customerMatch: null,
    guestCount: 1,
    heldOrderId: null,
  };
}

export function getDraftLineCount(draft: TableDraft | undefined): number {
  if (!draft) return 0;
  return draft.lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function calculateDraftTotal(lines: DraftLine[]): number {
  return lines.reduce((sum, line) => {
    const addonTotal = line.addons.reduce(
      (addonSum, addon) => addonSum + Number(addon.price || 0) * (addon.quantity || 1),
      0,
    );
    return (
      sum + ((Number(line.variant?.price ?? line.product.price) || 0) + addonTotal) * line.quantity
    );
  }, 0);
}

export function sendAttemptSignature(
  tableId: string,
  draft: DraftLine[],
  customerName: string,
  customerPhone: string,
  orderNotes: string,
  guestCount: number,
): string {
  const items = draft.map((line) => `${line.id}:${line.quantity}`).join('|');
  return `${tableId}|${items}|${customerName.trim()}|${customerPhone.trim()}|${orderNotes.trim()}|${guestCount}`;
}

export function getActiveOrderOfTable(table: ServerTable | null | undefined): ServerOrder | null {
  if (!table) return null;
  return table.activeOrder || table.current_order || null;
}

export function getReadyItemCount(order: ServerOrder | null | undefined): number {
  if (!order?.items) return 0;
  return order.items.filter((item) => item.status === 'ready' && !item.superseded).length;
}

export function resolveTableStatus(table: ServerTable): Table['status'] {
  const order = getActiveOrderOfTable(table);
  if (order) return 'occupied';
  if (
    table.status === 'occupied' ||
    table.status === 'reserved' ||
    table.status === 'cleaning' ||
    table.status === 'held'
  ) {
    return table.status;
  }
  return 'available';
}

export function isDisplayableOrderItem(item: ServerOrderItem): boolean {
  if (item.superseded) return false;
  return !['cancelled', 'voided', 'void_adjustment', 'refunded'].includes(item.status);
}

export function parseVariantSelectionName(raw: unknown): { id?: string; name?: string } | null {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      return {
        id: rec.id != null ? String(rec.id) : rec.variant_id != null ? String(rec.variant_id) : undefined,
        name: typeof rec.name === 'string' ? rec.name : typeof rec.variant_name === 'string' ? rec.variant_name : undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function loadDraftsFromStorage(userId: string): Record<string, TableDraft> {
  if (typeof window === 'undefined' || !userId) return {};
  try {
    const raw = window.sessionStorage?.getItem(`${DRAFT_STORAGE_PREFIX}${userId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, TableDraft> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (!val || typeof val !== 'object') continue;
      const rec = val as Partial<TableDraft>;
      if (!Array.isArray(rec.lines)) continue;
      result[key] = {
        lines: rec.lines,
        orderNotes: typeof rec.orderNotes === 'string' ? rec.orderNotes : '',
        customerName: typeof rec.customerName === 'string' ? rec.customerName : '',
        customerPhone: typeof rec.customerPhone === 'string' ? rec.customerPhone : '',
        customerMatch:
          rec.customerMatch && typeof rec.customerMatch === 'object' && rec.customerMatch.id
            ? { id: String(rec.customerMatch.id), name: String(rec.customerMatch.name || '') }
            : null,
        guestCount:
          typeof rec.guestCount === 'number' && Number.isInteger(rec.guestCount) && rec.guestCount > 0
            ? rec.guestCount
            : 1,
        heldOrderId: typeof rec.heldOrderId === 'string' ? rec.heldOrderId : null,
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function saveDraftsToStorage(userId: string, drafts: Record<string, TableDraft>): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const nonEmpty: Record<string, TableDraft> = {};
    for (const [key, draft] of Object.entries(drafts)) {
      if (
        draft.lines.length > 0 ||
        draft.orderNotes.trim() ||
        draft.customerName.trim() ||
        draft.customerPhone.trim() ||
        draft.heldOrderId ||
        draft.guestCount > 1
      ) {
        nonEmpty[key] = draft;
      }
    }
    const storageKey = `${DRAFT_STORAGE_PREFIX}${userId}`;
    if (Object.keys(nonEmpty).length === 0) {
      window.sessionStorage?.removeItem(storageKey);
    } else {
      window.sessionStorage?.setItem(storageKey, JSON.stringify(nonEmpty));
    }
  } catch {
    // Private browsing or storage quota unavailable.
  }
}

export function clearDraftsStorage(userId: string): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.sessionStorage?.removeItem(`${DRAFT_STORAGE_PREFIX}${userId}`);
  } catch {
    // Ignore storage errors.
  }
}
