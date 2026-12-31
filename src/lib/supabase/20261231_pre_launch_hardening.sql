-- ============================================================================
-- Pre-launch hardening + rupees/liters milk entry pricing
-- Run ONCE in Supabase Dashboard -> SQL Editor (idempotent, safe to re-run).
-- Affects only the database; the app works (with graceful fallback) before
-- this is applied, but RLS and exact rupee entries need this migration.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) MILK ENTRIES: store exact rupee amounts (pricing_method = 'amount')
-- ----------------------------------------------------------------------------
ALTER TABLE public.milk_entries
  ADD COLUMN IF NOT EXISTS entered_amount NUMERIC(10,2);

ALTER TABLE public.milk_entries
  ADD COLUMN IF NOT EXISTS pricing_method TEXT DEFAULT 'quantity';

UPDATE public.milk_entries
  SET pricing_method = 'quantity'
  WHERE pricing_method IS NULL OR pricing_method NOT IN ('quantity', 'amount');

-- Legacy DBs defined amount as a generated column (quantity * rate). Turn it
-- into a regular column so the trigger below can write the exact rupee value.
ALTER TABLE public.milk_entries
  ALTER COLUMN amount DROP EXPRESSION IF EXISTS;

ALTER TABLE public.milk_entries
  ALTER COLUMN amount SET DEFAULT 0;

-- Trigger keeps `amount` authoritative:
--   pricing_method = 'amount'   -> amount = entered_amount (2 dp), quantity = round(entered_amount / rate, 3)
--   pricing_method = 'quantity' -> amount = round(quantity * rate, 2), entered_amount = NULL
CREATE OR REPLACE FUNCTION public.set_milk_entry_amount()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.pricing_method = 'amount' THEN
    IF NEW.entered_amount IS NULL OR NEW.entered_amount <= 0 THEN
      RAISE EXCEPTION 'entered_amount must be greater than 0 for amount-based milk entries';
    END IF;
    IF NEW.rate_applied IS NULL OR NEW.rate_applied <= 0 THEN
      RAISE EXCEPTION 'rate_applied must be greater than 0';
    END IF;
    NEW.entered_amount := ROUND(NEW.entered_amount, 2);
    NEW.amount := NEW.entered_amount;
    -- Liters are an approximation of the fixed rupee amount; never store 0 L
    -- because the quantity column enforces quantity > 0.
    NEW.quantity := GREATEST(ROUND(NEW.entered_amount / NEW.rate_applied, 3), 0.001);
  ELSE
    NEW.pricing_method := 'quantity';
    IF NEW.quantity IS NULL OR NEW.quantity <= 0 THEN
      RAISE EXCEPTION 'quantity must be greater than 0';
    END IF;
    IF NEW.rate_applied IS NULL OR NEW.rate_applied <= 0 THEN
      RAISE EXCEPTION 'rate_applied must be greater than 0';
    END IF;
    NEW.quantity := ROUND(NEW.quantity, 3);
    NEW.amount := ROUND(NEW.quantity * NEW.rate_applied, 2);
    NEW.entered_amount := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS zz_milk_entries_set_amount ON public.milk_entries;

CREATE TRIGGER zz_milk_entries_set_amount
  BEFORE INSERT OR UPDATE OF quantity, rate_applied, pricing_method, entered_amount
  ON public.milk_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.set_milk_entry_amount();

-- Backfill entered_amount if any amount-based rows already exist.
UPDATE public.milk_entries
  SET entered_amount = ROUND(amount, 2)
  WHERE pricing_method = 'amount'
    AND entered_amount IS NULL
    AND amount IS NOT NULL
    AND amount > 0
    AND rate_applied > 0;

-- ----------------------------------------------------------------------------
-- 2) ROW LEVEL SECURITY + revoke anonymous access
--    Every row is owned by auth.uid() through the user_id column.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customers',
    'milk_entries',
    'payments',
    'expenses',
    'bills',
    'bill_line_items',
    'notifications',
    'milk_rates',
    'business_settings',
    'settings',
    'audit_logs',
    'users'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', t);

      -- Remove any old/permissive policies before creating strict ones.
      FOR r IN
        SELECT policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename = t
      LOOP
        EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, t);
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- Core owner tables (direct user_id ownership)
CREATE POLICY "customers_owner_all" ON public.customers
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "milk_entries_owner_all" ON public.milk_entries
  FOR ALL TO authenticated
  USING (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = milk_entries.customer_id AND c.user_id = auth.uid()
    )
  )
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = milk_entries.customer_id AND c.user_id = auth.uid()
    )
  );

CREATE POLICY "payments_owner_all" ON public.payments
  FOR ALL TO authenticated
  USING (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = payments.customer_id AND c.user_id = auth.uid()
    )
  )
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = payments.customer_id AND c.user_id = auth.uid()
    )
  );

CREATE POLICY "expenses_owner_all" ON public.expenses
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND (
      customer_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.customers c
        WHERE c.id = expenses.customer_id AND c.user_id = auth.uid()
      )
    )
  );

-- Bills and bill line items have no user_id column: derive ownership from the
-- customer they belong to.
CREATE POLICY "bills_owner_all" ON public.bills
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = bills.customer_id AND c.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = bills.customer_id AND c.user_id = auth.uid()
    )
  );

CREATE POLICY "bill_line_items_owner_all" ON public.bill_line_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.bills b
      JOIN public.customers c ON c.id = b.customer_id
      WHERE b.id = bill_line_items.bill_id AND c.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.bills b
      JOIN public.customers c ON c.id = b.customer_id
      WHERE b.id = bill_line_items.bill_id AND c.user_id = auth.uid()
    )
  );

-- Optional tables: add owner policies only when the expected column exists.
DO $$
BEGIN
  IF to_regclass('public.notifications') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'customer_id') THEN
    EXECUTE $p$
      CREATE POLICY "notifications_owner_all" ON public.notifications
        FOR ALL TO authenticated
        USING (EXISTS (SELECT 1 FROM public.customers c WHERE c.id = notifications.customer_id AND c.user_id = auth.uid()))
        WITH CHECK (EXISTS (SELECT 1 FROM public.customers c WHERE c.id = notifications.customer_id AND c.user_id = auth.uid()))
    $p$;
  END IF;

  IF to_regclass('public.audit_logs') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'user_id') THEN
    EXECUTE $p$
      CREATE POLICY "audit_logs_owner_select" ON public.audit_logs
        FOR SELECT TO authenticated
        USING (user_id = auth.uid())
    $p$;
  END IF;
END $$;

-- Note: milk_rates, business_settings, settings, users (legacy) now have RLS
-- enabled with no policies = default deny for anon/authenticated clients.
-- Service-role/server access continues to work. The current app does not use
-- these tables.

-- ----------------------------------------------------------------------------
-- 3) delete_user_account RPC (correct FK order + execute grants)
--    Deletes child rows BEFORE parents. Previously milk_entries were deleted
--    before bill_line_items, which fails with the ON DELETE RESTRICT FK.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_user_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Children first
  IF to_regclass('public.bill_line_items') IS NOT NULL THEN
    DELETE FROM public.bill_line_items
    WHERE bill_id IN (
            SELECT b.id FROM public.bills b
            JOIN public.customers c ON c.id = b.customer_id
            WHERE c.user_id = uid
          )
       OR milk_entry_id IN (
            SELECT id FROM public.milk_entries WHERE user_id = uid
          );
  END IF;

  IF to_regclass('public.bills') IS NOT NULL THEN
    DELETE FROM public.bills
    WHERE customer_id IN (SELECT id FROM public.customers WHERE user_id = uid);
  END IF;

  IF to_regclass('public.payments') IS NOT NULL THEN
    DELETE FROM public.payments WHERE user_id = uid;
  END IF;

  IF to_regclass('public.milk_entries') IS NOT NULL THEN
    DELETE FROM public.milk_entries WHERE user_id = uid;
  END IF;

  IF to_regclass('public.expenses') IS NOT NULL THEN
    DELETE FROM public.expenses WHERE user_id = uid;
  END IF;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    BEGIN
      DELETE FROM public.notifications
      WHERE customer_id IN (SELECT id FROM public.customers WHERE user_id = uid);
    EXCEPTION WHEN others THEN
      NULL; -- optional table with a different shape; never block account deletion
    END;
  END IF;

  IF to_regclass('public.customers') IS NOT NULL THEN
    DELETE FROM public.customers WHERE user_id = uid;
  END IF;

  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    BEGIN
      DELETE FROM public.audit_logs WHERE user_id = uid;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  -- Finally remove the auth user so the same email can register again.
  DELETE FROM auth.users WHERE id = uid;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_account() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_user_account() FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_user_account() TO authenticated;

-- Ask PostgREST to pick up the new column / RPC immediately.
NOTIFY pgrst, 'reload schema';
