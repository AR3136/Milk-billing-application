-- RUN THIS QUERY IN YOUR SUPABASE SQL EDITOR
-- This function deletes all user data securely and removes the auth user account
-- so you can sign up again with the exact same email address.
--
-- NOTE: The full, idempotent pre-launch migration supersedes this file:
--   src/lib/supabase/20261231_pre_launch_hardening.sql
-- Use that file for fresh setup. This copy is kept in sync for reference.

CREATE OR REPLACE FUNCTION public.delete_user_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER -- Runs with owner privileges to delete from auth.users
SET search_path = public, auth
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- 1. Delete bill line items FIRST (they reference milk_entries/bills with ON DELETE RESTRICT)
  IF to_regclass('public.bill_line_items') IS NOT NULL THEN
    DELETE FROM public.bill_line_items
    WHERE bill_id IN (
            SELECT b.id FROM public.bills b
            JOIN public.customers c ON c.id = b.customer_id
            WHERE c.user_id = uid
          )
       OR milk_entry_id IN (SELECT id FROM public.milk_entries WHERE user_id = uid);
  END IF;

  -- 2. Delete bills
  IF to_regclass('public.bills') IS NOT NULL THEN
    DELETE FROM public.bills
    WHERE customer_id IN (SELECT id FROM public.customers WHERE user_id = uid);
  END IF;

  -- 3. Delete payments, milk entries, expenses
  IF to_regclass('public.payments') IS NOT NULL THEN
    DELETE FROM public.payments WHERE user_id = uid;
  END IF;
  IF to_regclass('public.milk_entries') IS NOT NULL THEN
    DELETE FROM public.milk_entries WHERE user_id = uid;
  END IF;
  IF to_regclass('public.expenses') IS NOT NULL THEN
    DELETE FROM public.expenses WHERE user_id = uid;
  END IF;

  -- 4. Optional notifications tied to the user's customers
  IF to_regclass('public.notifications') IS NOT NULL THEN
    BEGIN
      DELETE FROM public.notifications
      WHERE customer_id IN (SELECT id FROM public.customers WHERE user_id = uid);
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  -- 5. Delete customers
  IF to_regclass('public.customers') IS NOT NULL THEN
    DELETE FROM public.customers WHERE user_id = uid;
  END IF;

  -- 6. Delete audit logs (never block deletion if legacy shape differs)
  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    BEGIN
      DELETE FROM public.audit_logs WHERE user_id = uid;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  -- 7. Delete the auth user itself
  DELETE FROM auth.users WHERE id = uid;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_account() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_user_account() FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_user_account() TO authenticated;
