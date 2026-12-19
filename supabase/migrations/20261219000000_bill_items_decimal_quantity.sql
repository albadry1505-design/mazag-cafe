-- Allow fractional/weighted quantities when split checks are synced from POS
ALTER TABLE public.pos_bill_items
  ALTER COLUMN quantity TYPE numeric(14,4)
  USING quantity::numeric(14,4);
