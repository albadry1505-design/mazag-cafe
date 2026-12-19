import { createClient } from 'jsr:@supabase/supabase-js@2';

const MAX_MUTATIONS_PER_BATCH = 250;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-store-id, x-pos-sync-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type SyncOp = 'upsert' | 'delete';

interface IncomingMutation {
  outbox_id?: number;
  entity_type: string;
  entity_id: string;
  op: SyncOp;
  row?: Record<string, unknown> | null;
}

interface StoreProfilePayload {
  business_name?: unknown;
  business_phone?: unknown;
  business_address?: unknown;
  country?: unknown;
  currency?: unknown;
  currency_symbol?: unknown;
  currency_fraction_digits?: unknown;
  timezone?: unknown;
  business_day_start_time?: unknown;
  service_model?: unknown;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toBool(value: unknown, fallback: boolean | null = null): boolean | null {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '1' || normalized === 'true') return true;
    if (normalized === '0' || normalized === 'false') return false;
  }
  return fallback;
}

function toNumber(value: unknown, fallback: number | null = null): number | null {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toInt(value: unknown, fallback: number | null = null): number | null {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isInteger(num) ? num : Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function toText(value: unknown, fallback: string | null = null): string | null {
  if (value === undefined || value === null) return fallback;
  const str = String(value);
  return str.length === 0 && fallback === null ? null : str;
}

function toNullableText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const str = String(value);
  return str === '' ? null : str;
}

function toDateOnly(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const str = String(value).trim();
  if (DATE_ONLY_RE.test(str)) return str;
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/**
 * SQLite stores UTC timestamps as `YYYY-MM-DD HH:MM:SS` or `YYYY-MM-DD HH:MM:SS.SSS` without `Z`.
 * Normalize all timestamps to ISO-8601 UTC so Postgres `timestamptz` preserves the exact instant.
 */
function toTimestamptz(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)) {
    return `${raw.replace(' ', 'T')}Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)) {
    return `${raw}Z`;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toJsonb(value: unknown, fallback: unknown = null): unknown {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    try {
      return JSON.parse(trimmed);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

type EntitySpec = {
  table: string;
  onConflict: string;
  idKind: 'text' | 'bigint' | 'bill_item';
  sanitize: (row: Record<string, unknown>, storeId: string, syncedAt: string) => Record<string, unknown> | null;
};

const ENTITY_SPECS: Record<string, EntitySpec> = {
  staff: {
    table: 'pos_staff',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const name = toNullableText(r.name);
      const role = toNullableText(r.role);
      if (!id || !name || !role) return null;
      return {
        store_id: storeId,
        id,
        name,
        role,
        is_active: toBool(r.is_active, true),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  categories: {
    table: 'pos_categories',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const name = toNullableText(r.name);
      if (!id || !name) return null;
      return {
        store_id: storeId,
        id,
        name,
        description: toNullableText(r.description),
        sort_order: toInt(r.sort_order, 0),
        is_active: toBool(r.is_active, true),
        parent_id: toNullableText(r.parent_id),
        color: toNullableText(r.color),
        icon: toNullableText(r.icon),
        deleted_at: toTimestamptz(r.deleted_at),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  products: {
    table: 'pos_products',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const name = toNullableText(r.name);
      if (!id || !name) return null;
      return {
        store_id: storeId,
        id,
        category_id: toNullableText(r.category_id),
        name,
        price: toNumber(r.price, 0),
        cost: toNumber(r.cost, 0),
        sku: toNullableText(r.sku),
        barcode: toNullableText(r.barcode),
        sale_unit: toText(r.sale_unit, 'each'),
        is_active: toBool(r.is_active, true),
        sort_order: toInt(r.sort_order, 0),
        tax_type: toNullableText(r.tax_type),
        tax_rate: toNumber(r.tax_rate, 0),
        deleted_at: toTimestamptz(r.deleted_at),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  payment_methods: {
    table: 'pos_payment_methods',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const name = toNullableText(r.name);
      if (id === null || !name) return null;
      return {
        store_id: storeId,
        id,
        name,
        is_active: toBool(r.is_active, true),
        sort_order: toInt(r.sort_order, 0),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  customers: {
    table: 'pos_customers',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const name = toNullableText(r.name);
      if (!id || !name) return null;
      return {
        store_id: storeId,
        id,
        name,
        email: toNullableText(r.email),
        phone: toNullableText(r.phone),
        country_code: toNullableText(r.country_code),
        address: toNullableText(r.address),
        is_active: toBool(r.is_active, true),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  tables: {
    table: 'pos_tables',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const number = toNullableText(r.number);
      if (!id || !number) return null;
      return {
        store_id: storeId,
        id,
        number,
        capacity: toInt(r.capacity, 4),
        status: toText(r.status, 'available'),
        floor: toNullableText(r.floor),
        section: toNullableText(r.section),
        position_x: toNumber(r.position_x),
        position_y: toNumber(r.position_y),
        is_active: toBool(r.is_active, true),
        reservation_customer_id: toNullableText(r.reservation_customer_id),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  orders: {
    table: 'pos_orders',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const orderNumber = toNullableText(r.order_number);
      if (id === null || !orderNumber) return null;
      return {
        store_id: storeId,
        id,
        order_number: orderNumber,
        table_id: toNullableText(r.table_id),
        customer_id: toNullableText(r.customer_id),
        user_id: toNullableText(r.user_id),
        type: toText(r.type, 'takeaway'),
        delivery_address: toNullableText(r.delivery_address),
        expected_payment_method: toNullableText(r.expected_payment_method),
        delivery_note: toNullableText(r.delivery_note),
        guest_count: toInt(r.guest_count),
        special_instructions: toNullableText(r.special_instructions),
        packaging_charge: toNumber(r.packaging_charge, 0),
        delivery_charge: toNumber(r.delivery_charge, 0),
        service_charge: toNumber(r.service_charge, 0),
        charges_breakdown: toJsonb(r.charges_breakdown, null),
        status: toText(r.status, 'pending'),
        release_status: toText(r.release_status, 'released'),
        scheduled_for: toTimestamptz(r.scheduled_for),
        released_at: toTimestamptz(r.released_at),
        checkout_stage: toText(r.checkout_stage, 'paid'),
        subtotal: toNumber(r.subtotal, 0),
        tax_amount: toNumber(r.tax_amount, 0),
        tax_breakdown: toJsonb(r.tax_breakdown, null),
        tax_snapshot: toJsonb(r.tax_snapshot, null),
        discount_amount: toNumber(r.discount_amount, 0),
        discount_type: toNullableText(r.discount_type),
        discount_value: toNumber(r.discount_value),
        discount_reason: toNullableText(r.discount_reason),
        round_off: toNumber(r.round_off, 0),
        total: toNumber(r.total, 0),
        online_platform: toNullableText(r.online_platform),
        external_order_id: toNullableText(r.external_order_id),
        cooking_started_at: toTimestamptz(r.cooking_started_at),
        ready_at: toTimestamptz(r.ready_at),
        served_at: toTimestamptz(r.served_at),
        completed_at: toTimestamptz(r.completed_at),
        cancelled_at: toTimestamptz(r.cancelled_at),
        cancellation_reason: toNullableText(r.cancellation_reason),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  order_items: {
    table: 'pos_order_items',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const orderId = toInt(r.order_id);
      const productName = toNullableText(r.product_name);
      if (id === null || orderId === null || !productName) return null;
      return {
        store_id: storeId,
        id,
        order_id: orderId,
        product_id: toNullableText(r.product_id),
        product_name: productName,
        product_sku: toNullableText(r.product_sku),
        unit_price: toNumber(r.unit_price, 0),
        quantity: toNumber(r.quantity, 1),
        subtotal: toNumber(r.subtotal, 0),
        tax_amount: toNumber(r.tax_amount, 0),
        tax_breakdown: toJsonb(r.tax_breakdown, null),
        tax_snapshot: toJsonb(r.tax_snapshot, null),
        tax_type: toNullableText(r.tax_type),
        discount_amount: toNumber(r.discount_amount, 0),
        total: toNumber(r.total, 0),
        variant_selection: toJsonb(r.variant_selection, null),
        modifier_selection: toJsonb(r.modifier_selection, null),
        addons: toJsonb(r.addons, null),
        special_instructions: toNullableText(r.special_instructions),
        status: toText(r.status, 'pending'),
        voided_at: toTimestamptz(r.voided_at),
        price_overridden: toBool(r.price_overridden, false),
        original_unit_price: toNumber(r.original_unit_price),
        price_override_reason: toNullableText(r.price_override_reason),
        price_overridden_by: toNullableText(r.price_overridden_by),
        price_overridden_at: toTimestamptz(r.price_overridden_at),
        ingredient_cost: toNumber(r.ingredient_cost),
        ingredient_cost_known: toBool(r.ingredient_cost_known, false),
        requires_kitchen: toBool(r.requires_kitchen, true),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  order_item_addons: {
    table: 'pos_order_item_addons',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const orderItemId = toInt(r.order_item_id);
      const addonName = toNullableText(r.addon_name);
      if (id === null || orderItemId === null || !addonName) return null;
      return {
        store_id: storeId,
        id,
        order_item_id: orderItemId,
        addon_id: toNullableText(r.addon_id),
        addon_name: addonName,
        price: toNumber(r.price, 0),
        quantity: toInt(r.quantity, 1),
        created_at: toTimestamptz(r.created_at),
        synced_at: syncedAt,
      };
    },
  },
  bills: {
    table: 'pos_bills',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const billNumber = toNullableText(r.bill_number);
      const orderId = toInt(r.order_id);
      if (id === null || !billNumber || orderId === null) return null;
      return {
        store_id: storeId,
        id,
        bill_number: billNumber,
        order_id: orderId,
        customer_id: toNullableText(r.customer_id),
        split_group_id: toNullableText(r.split_group_id),
        split_label: toNullableText(r.split_label),
        subtotal: toNumber(r.subtotal, 0),
        tax_amount: toNumber(r.tax_amount, 0),
        tax_breakdown: toJsonb(r.tax_breakdown, null),
        tax_snapshot: toJsonb(r.tax_snapshot, null),
        discount_amount: toNumber(r.discount_amount, 0),
        discount_type: toNullableText(r.discount_type),
        discount_value: toNumber(r.discount_value),
        discount_reason: toNullableText(r.discount_reason),
        delivery_charge: toNumber(r.delivery_charge, 0),
        packaging_charge: toNumber(r.packaging_charge, 0),
        service_charge: toNumber(r.service_charge, 0),
        charges_breakdown: toJsonb(r.charges_breakdown, null),
        round_off: toNumber(r.round_off, 0),
        total: toNumber(r.total, 0),
        paid_amount: toNumber(r.paid_amount, 0),
        balance: toNumber(r.balance, 0),
        payment_status: toText(r.payment_status, 'unpaid'),
        payment_details: toJsonb(r.payment_details, null),
        paid_at: toTimestamptz(r.paid_at),
        printed_at: toTimestamptz(r.printed_at),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  bill_items: {
    table: 'pos_bill_items',
    onConflict: 'store_id,bill_id,order_item_id',
    idKind: 'bill_item',
    sanitize: (r, storeId, syncedAt) => {
      const billId = toInt(r.bill_id);
      const orderItemId = toInt(r.order_item_id);
      const rawQty = toNumber(r.quantity);
      if (billId === null || orderItemId === null || rawQty === null || rawQty <= 0) return null;
      const quantity = Math.round(rawQty * 10000) / 10000;
      if (quantity <= 0) return null;
      return {
        store_id: storeId,
        bill_id: billId,
        order_item_id: orderItemId,
        quantity,
        synced_at: syncedAt,
      };
    },
  },
  refunds: {
    table: 'pos_refunds',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const billId = toInt(r.bill_id);
      const amountCents = toInt(r.amount_cents);
      const method = toNullableText(r.method);
      if (id === null || billId === null || amountCents === null || !method) return null;
      return {
        store_id: storeId,
        id,
        bill_id: billId,
        order_item_id: toInt(r.order_item_id),
        amount_cents: amountCents,
        method,
        reason: toNullableText(r.reason),
        shift_id: toNullableText(r.shift_id),
        cash_session_id: toInt(r.cash_session_id),
        approved_by: toNullableText(r.approved_by),
        created_by: toNullableText(r.created_by),
        created_at: toTimestamptz(r.created_at),
        synced_at: syncedAt,
      };
    },
  },
  cash_sessions: {
    table: 'pos_cash_sessions',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const status = toNullableText(r.status);
      if (id === null || !status) return null;
      return {
        store_id: storeId,
        id,
        opened_by: toNullableText(r.opened_by),
        opened_by_name: toText(r.opened_by_name, ''),
        opened_at: toTimestamptz(r.opened_at),
        opening_float_cents: toInt(r.opening_float_cents, 0),
        status,
        closed_at: toTimestamptz(r.closed_at),
        closed_by: toNullableText(r.closed_by),
        closure_id: toInt(r.closure_id),
        synced_at: syncedAt,
      };
    },
  },
  cash_closures: {
    table: 'pos_cash_closures',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const businessDate = toDateOnly(r.business_date);
      if (id === null || !businessDate) return null;
      return {
        store_id: storeId,
        id,
        scope: toText(r.scope, 'day'),
        business_date: businessDate,
        period_start: toTimestamptz(r.period_start),
        period_end: toTimestamptz(r.period_end),
        opening_float_cents: toInt(r.opening_float_cents, 0),
        expected_cash_cents: toInt(r.expected_cash_cents, 0),
        counted_cash_cents: toInt(r.counted_cash_cents, 0),
        variance_cents: toInt(r.variance_cents, 0),
        pay_in_cents: toInt(r.pay_in_cents, 0),
        pay_out_cents: toInt(r.pay_out_cents, 0),
        safe_drop_cents: toInt(r.safe_drop_cents, 0),
        gross_collected_cents: toInt(r.gross_collected_cents, 0),
        refunded_cents: toInt(r.refunded_cents, 0),
        net_collected_cents: toInt(r.net_collected_cents, 0),
        bill_count: toInt(r.bill_count, 0),
        refund_count: toInt(r.refund_count, 0),
        payment_methods_json: toJsonb(r.payment_methods_json, []),
        staff_sales_json: toJsonb(r.staff_sales_json, []),
        tax_components_json: toJsonb(r.tax_components_json, []),
        cash_movements_json: toJsonb(r.cash_movements_json, []),
        z_number: toInt(r.z_number),
        closed_by: toNullableText(r.closed_by),
        notes: toNullableText(r.notes),
        created_at: toTimestamptz(r.created_at),
        synced_at: syncedAt,
      };
    },
  },
  cash_drawer_movements: {
    table: 'pos_cash_drawer_movements',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const businessDate = toDateOnly(r.business_date);
      const movementType = toNullableText(r.movement_type);
      const amountCents = toInt(r.amount_cents);
      if (id === null || !businessDate || !movementType || amountCents === null) return null;
      return {
        store_id: storeId,
        id,
        business_date: businessDate,
        cash_session_id: toInt(r.cash_session_id),
        movement_type: movementType,
        amount_cents: amountCents,
        reason: toNullableText(r.reason),
        created_by: toNullableText(r.created_by),
        created_at: toTimestamptz(r.created_at),
        voided_at: toTimestamptz(r.voided_at),
        voided_by: toNullableText(r.voided_by),
        void_reason: toNullableText(r.void_reason),
        synced_at: syncedAt,
      };
    },
  },
  expense_categories: {
    table: 'pos_expense_categories',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const name = toNullableText(r.name);
      if (!id || !name) return null;
      return {
        store_id: storeId,
        id,
        name,
        is_active: toBool(r.is_active, true),
        created_by: toNullableText(r.created_by),
        updated_by: toNullableText(r.updated_by),
        created_at: toTimestamptz(r.created_at),
        updated_at: toTimestamptz(r.updated_at),
        synced_at: syncedAt,
      };
    },
  },
  expenses: {
    table: 'pos_expenses',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const categoryName = toNullableText(r.category_name);
      const description = toNullableText(r.description);
      const amountMinor = toInt(r.amount_minor);
      const currencyCode = toNullableText(r.currency_code);
      const incurredOn = toDateOnly(r.incurred_on);
      if (!id || !categoryName || !description || amountMinor === null || !currencyCode || !incurredOn) {
        return null;
      }
      return {
        store_id: storeId,
        id,
        category_id: toNullableText(r.category_id),
        category_name: categoryName,
        description,
        payee: toNullableText(r.payee),
        notes: toNullableText(r.notes),
        amount_minor: amountMinor,
        currency_code: currencyCode,
        incurred_on: incurredOn,
        created_by: toNullableText(r.created_by),
        created_at: toTimestamptz(r.created_at),
        replaces_expense_id: toNullableText(r.replaces_expense_id),
        voided_at: toTimestamptz(r.voided_at),
        voided_by: toNullableText(r.voided_by),
        void_reason: toNullableText(r.void_reason),
        synced_at: syncedAt,
      };
    },
  },
  expense_payments: {
    table: 'pos_expense_payments',
    onConflict: 'store_id,id',
    idKind: 'text',
    sanitize: (r, storeId, syncedAt) => {
      const id = toNullableText(r.id);
      const expenseId = toNullableText(r.expense_id);
      const amountMinor = toInt(r.amount_minor);
      const method = toNullableText(r.method);
      const businessDate = toDateOnly(r.business_date);
      if (!id || !expenseId || amountMinor === null || !method || !businessDate) return null;
      return {
        store_id: storeId,
        id,
        expense_id: expenseId,
        amount_minor: amountMinor,
        method,
        business_date: businessDate,
        reversal_of: toNullableText(r.reversal_of),
        reason: toNullableText(r.reason),
        reference: toNullableText(r.reference),
        cash_movement_id: toInt(r.cash_movement_id),
        created_by: toNullableText(r.created_by),
        created_at: toTimestamptz(r.created_at),
        synced_at: syncedAt,
      };
    },
  },
  order_audit_log: {
    table: 'pos_order_audit_log',
    onConflict: 'store_id,id',
    idKind: 'bigint',
    sanitize: (r, storeId, syncedAt) => {
      const id = toInt(r.id);
      const orderId = toInt(r.order_id);
      const action = toNullableText(r.action);
      if (id === null || orderId === null || !action) return null;
      return {
        store_id: storeId,
        id,
        order_id: orderId,
        order_item_id: toInt(r.order_item_id),
        actor_user_id: toNullableText(r.actor_user_id),
        action,
        details_json: toJsonb(r.details_json, null),
        created_at: toTimestamptz(r.created_at),
        synced_at: syncedAt,
      };
    },
  },
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Server misconfigured' }, 500);
  }

  const storeId = (req.headers.get('x-store-id') ?? '').trim();
  const syncToken = (req.headers.get('x-pos-sync-token') ?? '').trim();
  if (!UUID_RE.test(storeId) || !syncToken) {
    return jsonResponse({ error: 'Missing or invalid store credentials' }, 401);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const tokenHash = await sha256Hex(syncToken);
  const { data: verified, error: authErr } = await supabase.rpc('verify_pos_sync_credential', {
    p_store_id: storeId,
    p_token_hash: tokenHash,
  });
  if (authErr || verified !== true) {
    return jsonResponse({ error: 'Unauthorized store sync token' }, 401);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const serverTime = new Date().toISOString();

  if (body?.ping === true) {
    const { data: storeRow } = await supabase
      .from('stores')
      .select('id, name, business_name')
      .eq('id', storeId)
      .maybeSingle();
    return jsonResponse({
      ok: true,
      store_id: storeId,
      store_name: storeRow?.business_name || storeRow?.name || null,
      server_time: serverTime,
    });
  }

  const mutationsRaw = body?.mutations;
  if (mutationsRaw !== undefined && !Array.isArray(mutationsRaw)) {
    return jsonResponse({ error: 'mutations must be an array' }, 400);
  }
  const mutations = (mutationsRaw ?? []) as IncomingMutation[];
  if (mutations.length > MAX_MUTATIONS_PER_BATCH) {
    return jsonResponse(
      { error: `Too many mutations in one batch (max ${MAX_MUTATIONS_PER_BATCH})` },
      400,
    );
  }

  // Validate every entity_type upfront before applying any writes.
  for (const item of mutations) {
    if (!item || typeof item !== 'object') {
      return jsonResponse({ error: 'Invalid mutation entry' }, 400);
    }
    if (!(item.entity_type in ENTITY_SPECS)) {
      return jsonResponse(
        { error: `Unsupported or excluded entity_type: ${String(item.entity_type)}` },
        400,
      );
    }
    if (item.op !== 'upsert' && item.op !== 'delete') {
      return jsonResponse({ error: `Invalid op: ${String(item.op)}` }, 400);
    }
  }

  // Group upserts by table (deduping within batch so last mutation wins per key) and collect deletes.
  const upsertsByEntity = new Map<string, Map<string, Record<string, unknown>>>();
  const deletes: Array<{ spec: EntitySpec; entityId: string; outboxId: number | null }> = [];
  const appliedIds: number[] = [];
  const rejectedIds: number[] = [];

  for (const item of mutations) {
    const spec = ENTITY_SPECS[item.entity_type];
    const outboxId =
      typeof item.outbox_id === 'number' && Number.isInteger(item.outbox_id)
        ? item.outbox_id
        : null;
    if (!spec) {
      if (outboxId !== null) rejectedIds.push(outboxId);
      continue;
    }
    if (item.op === 'delete') {
      const entityId = String(item.entity_id ?? '').trim();
      if (!entityId) {
        if (outboxId !== null) rejectedIds.push(outboxId);
        continue;
      }
      deletes.push({ spec, entityId, outboxId });
      continue;
    }
    if (!item.row || typeof item.row !== 'object' || Array.isArray(item.row)) {
      if (outboxId !== null) rejectedIds.push(outboxId);
      continue;
    }
    const sanitized = spec.sanitize(item.row, storeId, serverTime);
    if (!sanitized) {
      if (outboxId !== null) rejectedIds.push(outboxId);
      continue;
    }

    let entityMap = upsertsByEntity.get(item.entity_type);
    if (!entityMap) {
      entityMap = new Map();
      upsertsByEntity.set(item.entity_type, entityMap);
    }
    entityMap.set(String(item.entity_id), sanitized);
    if (outboxId !== null) appliedIds.push(outboxId);
  }

  for (const [entityType, entityMap] of upsertsByEntity.entries()) {
    const spec = ENTITY_SPECS[entityType];
    const rows = Array.from(entityMap.values());
    if (rows.length === 0) continue;
    const { error } = await supabase
      .from(spec.table)
      .upsert(rows, { onConflict: spec.onConflict });
    if (error) {
      console.error(`[pos-sync-ingest] Upsert failed for ${spec.table}:`, error);
      return jsonResponse({ error: `Failed to sync ${spec.table}: ${error.message}` }, 500);
    }
  }

  for (const del of deletes) {
    if (del.spec.idKind === 'bill_item') {
      const [billIdStr, itemIdStr] = del.entityId.split(':');
      const billId = toInt(billIdStr);
      const orderItemId = toInt(itemIdStr);
      if (billId !== null && orderItemId !== null) {
        const { error } = await supabase
          .from(del.spec.table)
          .delete()
          .eq('store_id', storeId)
          .eq('bill_id', billId)
          .eq('order_item_id', orderItemId);
        if (error) {
          console.error(`[pos-sync-ingest] Delete failed for ${del.spec.table}:`, error);
          return jsonResponse({ error: `Failed to delete ${del.spec.table}: ${error.message}` }, 500);
        }
        if (del.outboxId !== null) appliedIds.push(del.outboxId);
      } else if (del.outboxId !== null) {
        rejectedIds.push(del.outboxId);
      }
    } else if (del.spec.idKind === 'bigint') {
      const id = toInt(del.entityId);
      if (id !== null) {
        const { error } = await supabase
          .from(del.spec.table)
          .delete()
          .eq('store_id', storeId)
          .eq('id', id);
        if (error) {
          console.error(`[pos-sync-ingest] Delete failed for ${del.spec.table}:`, error);
          return jsonResponse({ error: `Failed to delete ${del.spec.table}: ${error.message}` }, 500);
        }
        if (del.outboxId !== null) appliedIds.push(del.outboxId);
      } else if (del.outboxId !== null) {
        rejectedIds.push(del.outboxId);
      }
    } else {
      if (del.entityId) {
        const { error } = await supabase
          .from(del.spec.table)
          .delete()
          .eq('store_id', storeId)
          .eq('id', del.entityId);
        if (error) {
          console.error(`[pos-sync-ingest] Delete failed for ${del.spec.table}:`, error);
          return jsonResponse({ error: `Failed to delete ${del.spec.table}: ${error.message}` }, 500);
        }
        if (del.outboxId !== null) appliedIds.push(del.outboxId);
      } else if (del.outboxId !== null) {
        rejectedIds.push(del.outboxId);
      }
    }
  }

  // Update store sync metadata & optional store_profile.
  const storePatch: Record<string, unknown> = {
    last_synced_at: serverTime,
    updated_at: serverTime,
  };
  if (typeof body.batch_id === 'string' && body.batch_id.trim()) {
    storePatch.last_sync_batch_id = body.batch_id.trim().slice(0, 128);
  }
  const profile = body.store_profile as StoreProfilePayload | undefined;
  if (profile && typeof profile === 'object' && !Array.isArray(profile)) {
    const businessName = toNullableText(profile.business_name);
    if (businessName !== null) {
      storePatch.business_name = businessName;
      storePatch.name = businessName;
    }
    if (profile.business_phone !== undefined) {
      storePatch.business_phone = toNullableText(profile.business_phone);
    }
    if (profile.business_address !== undefined) {
      storePatch.business_address = toNullableText(profile.business_address);
    }
    if (profile.country !== undefined) {
      storePatch.country = toNullableText(profile.country);
    }
    const currency = toNullableText(profile.currency);
    if (currency !== null) storePatch.currency = currency;
    const currencySymbol = toNullableText(profile.currency_symbol);
    if (currencySymbol !== null) storePatch.currency_symbol = currencySymbol;
    const fractionDigits = toInt(profile.currency_fraction_digits);
    if (fractionDigits !== null && fractionDigits >= 0 && fractionDigits <= 4) {
      storePatch.currency_fraction_digits = fractionDigits;
    }
    const timezone = toNullableText(profile.timezone);
    if (timezone !== null) storePatch.timezone = timezone;
    const dayStart = toNullableText(profile.business_day_start_time);
    if (dayStart !== null && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dayStart)) {
      storePatch.business_day_start_time = dayStart;
    }
    if (profile.service_model !== undefined) {
      storePatch.service_model = toNullableText(profile.service_model);
    }
  }

  const { error: storeErr } = await supabase
    .from('stores')
    .update(storePatch)
    .eq('id', storeId);
  if (storeErr) {
    console.error('[pos-sync-ingest] Store metadata update failed:', storeErr);
    return jsonResponse({ error: `Failed to update store metadata: ${storeErr.message}` }, 500);
  }

  return jsonResponse({
    ok: true,
    applied_ids: appliedIds,
    rejected_ids: rejectedIds,
    server_time: serverTime,
  });
});
