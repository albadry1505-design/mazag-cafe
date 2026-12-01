-- Mazag Cafe Cloud Sync & Read-Only Management Portal Schema
-- Strict Read-Only enforcement for authenticated management users; writes happen solely via Edge Function (service_role).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

-- ── Core store & membership tables ──────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.stores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  business_name text,
  business_phone text,
  business_address text,
  country text,
  currency text NOT NULL DEFAULT 'EGP',
  currency_symbol text NOT NULL DEFAULT 'EGP',
  currency_fraction_digits integer NOT NULL DEFAULT 2,
  timezone text NOT NULL DEFAULT 'Africa/Cairo',
  business_day_start_time text NOT NULL DEFAULT '00:00',
  service_model text,
  last_synced_at timestamptz,
  last_sync_batch_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.store_sync_credentials (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  sync_token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  rotated_at timestamptz
);

ALTER TABLE private.store_sync_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.store_sync_credentials FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.store_members (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'manager', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_store_members_user_store
  ON public.store_members(user_id, store_id);

-- ── Security helper functions ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.is_store_member(p_store_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.store_members sm
    WHERE sm.store_id = p_store_id
      AND sm.user_id = (SELECT auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION private.is_store_member(uuid) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_store_member(uuid) TO authenticated;

-- Exposed exclusively to service_role so the Edge Function can verify store sync tokens
-- without exposing private.store_sync_credentials over PostgREST.
CREATE OR REPLACE FUNCTION public.verify_pos_sync_credential(p_store_id uuid, p_token_hash text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM private.store_sync_credentials c
    WHERE c.store_id = p_store_id
      AND c.sync_token_hash = p_token_hash
  );
$$;

REVOKE ALL ON FUNCTION public.verify_pos_sync_credential(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_pos_sync_credential(uuid, text) TO service_role;

-- ── 19 Mirrored POS Tables (no cross-table FKs to avoid batch ordering deadlocks) ──

CREATE TABLE IF NOT EXISTS public.pos_staff (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  name text NOT NULL,
  role text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_categories (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  name text NOT NULL,
  description text,
  sort_order integer DEFAULT 0,
  is_active boolean DEFAULT true,
  parent_id text,
  color text,
  icon text,
  deleted_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_products (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  category_id text,
  name text NOT NULL,
  price numeric(14,4) DEFAULT 0,
  cost numeric(14,4) DEFAULT 0,
  sku text,
  barcode text,
  sale_unit text DEFAULT 'each',
  is_active boolean DEFAULT true,
  sort_order integer DEFAULT 0,
  tax_type text,
  tax_rate numeric(10,4) DEFAULT 0,
  deleted_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_payment_methods (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  name text NOT NULL,
  is_active boolean DEFAULT true,
  sort_order integer DEFAULT 0,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_customers (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  name text NOT NULL,
  email text,
  phone text,
  country_code text,
  address text,
  is_active boolean DEFAULT true,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_tables (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  number text NOT NULL,
  capacity integer DEFAULT 4,
  status text DEFAULT 'available',
  floor text,
  section text,
  position_x double precision,
  position_y double precision,
  is_active boolean DEFAULT true,
  reservation_customer_id text,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_orders (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  order_number text NOT NULL,
  table_id text,
  customer_id text,
  user_id text,
  type text DEFAULT 'takeaway',
  delivery_address text,
  expected_payment_method text,
  delivery_note text,
  guest_count integer,
  special_instructions text,
  packaging_charge numeric(14,4) DEFAULT 0,
  delivery_charge numeric(14,4) DEFAULT 0,
  service_charge numeric(14,4) DEFAULT 0,
  charges_breakdown jsonb,
  status text DEFAULT 'pending',
  release_status text DEFAULT 'released',
  scheduled_for timestamptz,
  released_at timestamptz,
  checkout_stage text DEFAULT 'paid',
  subtotal numeric(14,4) DEFAULT 0,
  tax_amount numeric(14,4) DEFAULT 0,
  tax_breakdown jsonb,
  tax_snapshot jsonb,
  discount_amount numeric(14,4) DEFAULT 0,
  discount_type text,
  discount_value numeric(14,4),
  discount_reason text,
  round_off numeric(14,4) DEFAULT 0,
  total numeric(14,4) DEFAULT 0,
  online_platform text,
  external_order_id text,
  cooking_started_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_order_items (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  order_id bigint NOT NULL,
  product_id text,
  product_name text NOT NULL,
  product_sku text,
  unit_price numeric(14,4) NOT NULL,
  quantity numeric(14,4) NOT NULL DEFAULT 1,
  subtotal numeric(14,4) NOT NULL,
  tax_amount numeric(14,4) DEFAULT 0,
  tax_breakdown jsonb,
  tax_snapshot jsonb,
  tax_type text,
  discount_amount numeric(14,4) DEFAULT 0,
  total numeric(14,4) NOT NULL,
  variant_selection jsonb,
  modifier_selection jsonb,
  addons jsonb,
  special_instructions text,
  status text DEFAULT 'pending',
  voided_at timestamptz,
  price_overridden boolean DEFAULT false,
  original_unit_price numeric(14,4),
  price_override_reason text,
  price_overridden_by text,
  price_overridden_at timestamptz,
  ingredient_cost numeric(14,4),
  ingredient_cost_known boolean DEFAULT false,
  requires_kitchen boolean DEFAULT true,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_order_item_addons (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  order_item_id bigint NOT NULL,
  addon_id text,
  addon_name text NOT NULL,
  price numeric(14,4) DEFAULT 0,
  quantity integer DEFAULT 1,
  created_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_bills (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  bill_number text NOT NULL,
  order_id bigint NOT NULL,
  customer_id text,
  split_group_id text,
  split_label text,
  subtotal numeric(14,4) DEFAULT 0,
  tax_amount numeric(14,4) DEFAULT 0,
  tax_breakdown jsonb,
  tax_snapshot jsonb,
  discount_amount numeric(14,4) DEFAULT 0,
  discount_type text,
  discount_value numeric(14,4),
  discount_reason text,
  delivery_charge numeric(14,4) DEFAULT 0,
  packaging_charge numeric(14,4) DEFAULT 0,
  service_charge numeric(14,4) DEFAULT 0,
  charges_breakdown jsonb,
  round_off numeric(14,4) DEFAULT 0,
  total numeric(14,4) DEFAULT 0,
  paid_amount numeric(14,4) DEFAULT 0,
  balance numeric(14,4) DEFAULT 0,
  payment_status text DEFAULT 'unpaid',
  payment_details jsonb,
  paid_at timestamptz,
  printed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_bill_items (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  bill_id bigint NOT NULL,
  order_item_id bigint NOT NULL,
  quantity integer NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, bill_id, order_item_id)
);

CREATE TABLE IF NOT EXISTS public.pos_refunds (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  bill_id bigint NOT NULL,
  order_item_id bigint,
  amount_cents bigint NOT NULL,
  method text NOT NULL,
  reason text,
  shift_id text,
  cash_session_id bigint,
  approved_by text,
  created_by text,
  created_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_cash_sessions (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  opened_by text,
  opened_by_name text,
  opened_at timestamptz,
  opening_float_cents bigint DEFAULT 0,
  status text NOT NULL,
  closed_at timestamptz,
  closed_by text,
  closure_id bigint,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_cash_closures (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  scope text NOT NULL,
  business_date date NOT NULL,
  period_start timestamptz,
  period_end timestamptz,
  opening_float_cents bigint DEFAULT 0,
  expected_cash_cents bigint DEFAULT 0,
  counted_cash_cents bigint DEFAULT 0,
  variance_cents bigint DEFAULT 0,
  pay_in_cents bigint DEFAULT 0,
  pay_out_cents bigint DEFAULT 0,
  safe_drop_cents bigint DEFAULT 0,
  gross_collected_cents bigint DEFAULT 0,
  refunded_cents bigint DEFAULT 0,
  net_collected_cents bigint DEFAULT 0,
  bill_count integer DEFAULT 0,
  refund_count integer DEFAULT 0,
  payment_methods_json jsonb DEFAULT '[]'::jsonb,
  staff_sales_json jsonb DEFAULT '[]'::jsonb,
  tax_components_json jsonb DEFAULT '[]'::jsonb,
  cash_movements_json jsonb DEFAULT '[]'::jsonb,
  z_number integer,
  closed_by text,
  notes text,
  created_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_cash_drawer_movements (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  business_date date NOT NULL,
  cash_session_id bigint,
  movement_type text NOT NULL,
  amount_cents bigint NOT NULL,
  reason text,
  created_by text,
  created_at timestamptz,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_expense_categories (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  name text NOT NULL,
  is_active boolean DEFAULT true,
  created_by text,
  updated_by text,
  created_at timestamptz,
  updated_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_expenses (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  category_id text,
  category_name text NOT NULL,
  description text NOT NULL,
  payee text,
  notes text,
  amount_minor bigint NOT NULL,
  currency_code text NOT NULL,
  incurred_on date NOT NULL,
  created_by text,
  created_at timestamptz,
  replaces_expense_id text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_expense_payments (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id text NOT NULL,
  expense_id text NOT NULL,
  amount_minor bigint NOT NULL,
  method text NOT NULL,
  business_date date NOT NULL,
  reversal_of text,
  reason text,
  reference text,
  cash_movement_id bigint,
  created_by text,
  created_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE TABLE IF NOT EXISTS public.pos_order_audit_log (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  id bigint NOT NULL,
  order_id bigint NOT NULL,
  order_item_id bigint,
  actor_user_id text,
  action text NOT NULL,
  details_json jsonb,
  created_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

-- ── Indexes for dashboard, live tables, orders, and reports ──────────────────

CREATE INDEX IF NOT EXISTS idx_pos_orders_store_status_created
  ON public.pos_orders(store_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pos_orders_store_active_table
  ON public.pos_orders(store_id, table_id)
  WHERE status IN ('pending', 'preparing', 'ready', 'served');

CREATE INDEX IF NOT EXISTS idx_pos_orders_store_created
  ON public.pos_orders(store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pos_order_items_store_order
  ON public.pos_order_items(store_id, order_id);

CREATE INDEX IF NOT EXISTS idx_pos_order_items_store_created
  ON public.pos_order_items(store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pos_order_item_addons_store_item
  ON public.pos_order_item_addons(store_id, order_item_id);

CREATE INDEX IF NOT EXISTS idx_pos_bills_store_paid_at
  ON public.pos_bills(store_id, paid_at DESC);

CREATE INDEX IF NOT EXISTS idx_pos_bills_store_order
  ON public.pos_bills(store_id, order_id);

CREATE INDEX IF NOT EXISTS idx_pos_bills_store_payment_status
  ON public.pos_bills(store_id, payment_status);

CREATE INDEX IF NOT EXISTS idx_pos_refunds_store_created
  ON public.pos_refunds(store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pos_refunds_store_bill
  ON public.pos_refunds(store_id, bill_id);

CREATE INDEX IF NOT EXISTS idx_pos_cash_sessions_store_status_opened
  ON public.pos_cash_sessions(store_id, status, opened_at DESC);

CREATE INDEX IF NOT EXISTS idx_pos_cash_closures_store_scope_date
  ON public.pos_cash_closures(store_id, scope, business_date DESC);

CREATE INDEX IF NOT EXISTS idx_pos_cash_drawer_movements_store_date_session
  ON public.pos_cash_drawer_movements(store_id, business_date DESC, cash_session_id);

CREATE INDEX IF NOT EXISTS idx_pos_expenses_store_incurred
  ON public.pos_expenses(store_id, incurred_on DESC);

CREATE INDEX IF NOT EXISTS idx_pos_expense_payments_store_date
  ON public.pos_expense_payments(store_id, business_date DESC);

CREATE INDEX IF NOT EXISTS idx_pos_expense_payments_store_expense
  ON public.pos_expense_payments(store_id, expense_id);

CREATE INDEX IF NOT EXISTS idx_pos_tables_store_active_floor
  ON public.pos_tables(store_id, is_active, floor, number);

CREATE INDEX IF NOT EXISTS idx_pos_customers_store_name
  ON public.pos_customers(store_id, name);

CREATE INDEX IF NOT EXISTS idx_pos_order_audit_log_store_order
  ON public.pos_order_audit_log(store_id, order_id, created_at DESC);

-- ── Strict Read-Only Grants & Row Level Security ────────────────────────────

ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_order_item_addons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bill_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_cash_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_cash_drawer_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_expense_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_order_audit_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public FROM authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;

CREATE POLICY stores_select_member ON public.stores
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(id)));

CREATE POLICY store_members_select_self ON public.store_members
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY pos_staff_select ON public.pos_staff
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_categories_select ON public.pos_categories
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_products_select ON public.pos_products
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_payment_methods_select ON public.pos_payment_methods
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_customers_select ON public.pos_customers
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_tables_select ON public.pos_tables
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_orders_select ON public.pos_orders
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_order_items_select ON public.pos_order_items
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_order_item_addons_select ON public.pos_order_item_addons
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_bills_select ON public.pos_bills
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_bill_items_select ON public.pos_bill_items
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_refunds_select ON public.pos_refunds
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_cash_sessions_select ON public.pos_cash_sessions
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_cash_closures_select ON public.pos_cash_closures
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_cash_drawer_movements_select ON public.pos_cash_drawer_movements
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_expense_categories_select ON public.pos_expense_categories
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_expenses_select ON public.pos_expenses
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_expense_payments_select ON public.pos_expense_payments
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

CREATE POLICY pos_order_audit_log_select ON public.pos_order_audit_log
  FOR SELECT TO authenticated
  USING ((SELECT private.is_store_member(store_id)));

-- ── Supabase Realtime ───────────────────────────────────────────────────────

ALTER PUBLICATION supabase_realtime ADD TABLE
  public.stores,
  public.pos_tables,
  public.pos_orders,
  public.pos_order_items,
  public.pos_bills,
  public.pos_refunds,
  public.pos_cash_sessions,
  public.pos_cash_closures,
  public.pos_expenses;
