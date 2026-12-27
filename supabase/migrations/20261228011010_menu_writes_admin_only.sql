-- Only admins may write menus from a client (WEB-SEC-101).
--
-- 20260317000001 let any signed-in account INSERT into restaurant_menus and
-- restaurant_menu_items (WITH CHECK auth.role() = 'authenticated'), so a
-- throwaway account could publish dishes and prices on any restaurant page and
-- into dish search. Its four UPDATE/DELETE policies test the JWT's role claim
-- for 'admin'. A Supabase user token carries 'authenticated' there, so they
-- matched nobody: Delete and Restore in the admin menu viewer changed no rows
-- and reported success.
--
-- All six become TO authenticated on public.is_admin(). SELECT stays public.
--
-- WHO WRITES THESE TABLES. Checked 2026-12-27:
--   grep -rn "restaurant_menus\|restaurant_menu_items" src ios android supabase/functions scripts
--   * src/components/admin/MenuItemsViewer.tsx: delete and set-current. Admin only.
--   * src/: no insert. ios/ and android/: neither table is named at all, so no
--     shipped app loses a write.
--   * supabase/functions/scrape-restaurant-menus and parse-menu-upload insert
--     with the service role, which bypasses RLS.
--   * scripts/ run as the service role or the database owner.
--
-- accessibility_reports carried the same dead JWT test in its two admin
-- policies, beside a read of profiles.role, a column production has never had
-- (20260822000007). They become is_admin() too. Guarded, because
-- .github/migration-drift-baseline.json lists that table's migration as
-- ledgered but never applied.
--
-- Manual check, as a signed-in account that is not an admin:
--   INSERT INTO restaurant_menu_items (menu_id, item_name) VALUES ('<menu>', 'x');
--   ERROR: new row violates row-level security policy for table "restaurant_menu_items"
-- Run on a local Postgres 16 on 2026-12-27: refused for a non-admin on both
-- tables, UPDATE and DELETE touch 0 rows, and all three work for an admin.

DROP POLICY IF EXISTS "Authenticated users can insert menus" ON public.restaurant_menus;
DROP POLICY IF EXISTS "Admins can insert menus" ON public.restaurant_menus;
DROP POLICY IF EXISTS "Admins can update menus" ON public.restaurant_menus;
DROP POLICY IF EXISTS "Admins can delete menus" ON public.restaurant_menus;

CREATE POLICY "Admins can insert menus"
  ON public.restaurant_menus FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "Admins can update menus"
  ON public.restaurant_menus FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "Admins can delete menus"
  ON public.restaurant_menus FOR DELETE TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Authenticated users can insert menu items" ON public.restaurant_menu_items;
DROP POLICY IF EXISTS "Admins can insert menu items" ON public.restaurant_menu_items;
DROP POLICY IF EXISTS "Admins can update menu items" ON public.restaurant_menu_items;
DROP POLICY IF EXISTS "Admins can delete menu items" ON public.restaurant_menu_items;

CREATE POLICY "Admins can insert menu items"
  ON public.restaurant_menu_items FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "Admins can update menu items"
  ON public.restaurant_menu_items FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "Admins can delete menu items"
  ON public.restaurant_menu_items FOR DELETE TO authenticated
  USING (public.is_admin());

DO $$
BEGIN
  IF to_regclass('public.accessibility_reports') IS NULL THEN
    RAISE NOTICE 'accessibility_reports does not exist here; its policies are left alone';
    RETURN;
  END IF;

  DROP POLICY IF EXISTS "Admins can view accessibility reports" ON public.accessibility_reports;
  CREATE POLICY "Admins can view accessibility reports"
    ON public.accessibility_reports FOR SELECT TO authenticated
    USING (public.is_admin());

  DROP POLICY IF EXISTS "Admins can update accessibility reports" ON public.accessibility_reports;
  CREATE POLICY "Admins can update accessibility reports"
    ON public.accessibility_reports FOR UPDATE TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());
END;
$$;
