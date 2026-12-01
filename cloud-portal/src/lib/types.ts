export interface StoreRow {
  id: string;
  name: string;
  business_name: string | null;
  business_phone: string | null;
  business_address: string | null;
  country: string | null;
  currency: string;
  currency_symbol: string;
  currency_fraction_digits: number;
  timezone: string;
  business_day_start_time: string;
  service_model: string | null;
  last_synced_at: string | null;
  last_sync_batch_id: string | null;
}

export interface StaffRow {
  store_id: string;
  id: string;
  name: string;
  role: string;
  is_active: boolean;
}

export interface CategoryRow {
  store_id: string;
  id: string;
  name: string;
  color: string | null;
  sort_order: number | null;
  is_active: boolean | null;
  deleted_at: string | null;
}

export interface ProductRow {
  store_id: string;
  id: string;
  category_id: string | null;
  name: string;
  price: number;
  cost: number | null;
  sku: string | null;
  is_active: boolean | null;
  deleted_at: string | null;
}

export interface CustomerRow {
  store_id: string;
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  country_code: string | null;
  address: string | null;
  is_active: boolean | null;
}

export interface TableRow {
  store_id: string;
  id: string;
  number: string;
  capacity: number | null;
  status: string;
  floor: string | null;
  section: string | null;
  position_x: number | null;
  position_y: number | null;
  is_active: boolean | null;
  reservation_customer_id: string | null;
  updated_at: string | null;
}

export interface OrderRow {
  store_id: string;
  id: number;
  order_number: string;
  table_id: string | null;
  customer_id: string | null;
  user_id: string | null;
  type: string;
  delivery_address: string | null;
  delivery_note: string | null;
  guest_count: number | null;
  special_instructions: string | null;
  packaging_charge: number | null;
  delivery_charge: number | null;
  service_charge: number | null;
  status: string;
  release_status: string | null;
  subtotal: number;
  tax_amount: number;
  tax_breakdown: unknown;
  discount_amount: number;
  discount_type: string | null;
  discount_value: number | null;
  discount_reason: string | null;
  round_off: number | null;
  total: number;
  online_platform: string | null;
  external_order_id: string | null;
  cooking_started_at: string | null;
  ready_at: string | null;
  served_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface OrderItemRow {
  store_id: string;
  id: number;
  order_id: number;
  product_id: string | null;
  product_name: string;
  product_sku: string | null;
  unit_price: number;
  quantity: number;
  subtotal: number;
  tax_amount: number | null;
  tax_breakdown: unknown;
  discount_amount: number | null;
  total: number;
  variant_selection: unknown;
  modifier_selection: unknown;
  addons: unknown;
  special_instructions: string | null;
  status: string;
  voided_at: string | null;
  price_overridden: boolean | null;
  original_unit_price: number | null;
  price_override_reason: string | null;
  price_overridden_by: string | null;
  price_overridden_at: string | null;
  ingredient_cost: number | null;
  ingredient_cost_known: boolean | null;
  created_at: string | null;
}

export interface OrderItemAddonRow {
  store_id: string;
  id: number;
  order_item_id: number;
  addon_name: string;
  price: number;
  quantity: number;
}

export interface BillRow {
  store_id: string;
  id: number;
  bill_number: string;
  order_id: number;
  customer_id: string | null;
  split_group_id: string | null;
  split_label: string | null;
  subtotal: number;
  tax_amount: number;
  tax_breakdown: unknown;
  discount_amount: number;
  discount_type: string | null;
  discount_reason: string | null;
  delivery_charge: number | null;
  packaging_charge: number | null;
  service_charge: number | null;
  round_off: number | null;
  total: number;
  paid_amount: number;
  balance: number;
  payment_status: string;
  payment_details: unknown;
  paid_at: string | null;
  created_at: string | null;
}

export interface RefundRow {
  store_id: string;
  id: number;
  bill_id: number;
  order_item_id: number | null;
  amount_cents: number;
  method: string;
  reason: string | null;
  cash_session_id: number | null;
  approved_by: string | null;
  created_by: string | null;
  created_at: string | null;
}

export interface CashSessionRow {
  store_id: string;
  id: number;
  opened_by: string | null;
  opened_by_name: string | null;
  opened_at: string | null;
  opening_float_cents: number;
  status: string;
  closed_at: string | null;
  closed_by: string | null;
  closure_id: number | null;
}

export interface CashClosureRow {
  store_id: string;
  id: number;
  scope: string;
  business_date: string;
  period_start: string | null;
  period_end: string | null;
  opening_float_cents: number;
  expected_cash_cents: number;
  counted_cash_cents: number;
  variance_cents: number;
  pay_in_cents: number;
  pay_out_cents: number;
  safe_drop_cents: number;
  gross_collected_cents: number;
  refunded_cents: number;
  net_collected_cents: number;
  bill_count: number;
  refund_count: number;
  payment_methods_json: Array<{ method: string; count: number; total_cents: number }>;
  staff_sales_json: Array<{ name: string; role: string; orderCount: number; revenue_cents: number }>;
  tax_components_json: Array<{ title: string; rate?: number | null; amount: number }>;
  cash_movements_json: Array<{
    id?: number;
    movement_type: string;
    amount_cents: number;
    reason?: string | null;
    created_at?: string;
  }>;
  z_number: number | null;
  closed_by: string | null;
  notes: string | null;
  created_at: string | null;
}

export interface CashDrawerMovementRow {
  store_id: string;
  id: number;
  business_date: string;
  cash_session_id: number | null;
  movement_type: string;
  amount_cents: number;
  reason: string | null;
  created_by: string | null;
  created_at: string | null;
  voided_at: string | null;
}

export interface ExpenseRow {
  store_id: string;
  id: string;
  category_id: string | null;
  category_name: string;
  description: string;
  payee: string | null;
  notes: string | null;
  amount_minor: number;
  currency_code: string;
  incurred_on: string;
  created_by: string | null;
  created_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
}

export interface ExpensePaymentRow {
  store_id: string;
  id: string;
  expense_id: string;
  amount_minor: number;
  method: string;
  business_date: string;
  reversal_of: string | null;
  reason: string | null;
  reference: string | null;
  created_by: string | null;
  created_at: string | null;
}

export interface OrderAuditRow {
  store_id: string;
  id: number;
  order_id: number;
  order_item_id: number | null;
  actor_user_id: string | null;
  action: string;
  details_json: unknown;
  created_at: string | null;
}
