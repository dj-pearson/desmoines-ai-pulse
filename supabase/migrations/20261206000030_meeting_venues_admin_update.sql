-- WEB-BE-055 slice 6: admins can edit public.meeting_venues.
--
-- meeting_venues backs the venue cards at /group-travel. Its migration
-- (20260228000007) gave it public SELECT and admin INSERT and nothing else,
-- so a seeded row could only be corrected by another migration, and an
-- update from /admin/meeting-venues would be silently refused (RLS turns a
-- refused UPDATE into zero rows, not an error).
--
-- This adds an UPDATE policy for the same roles the INSERT policy admits
-- (user_roles.role admin or root_admin), with the same test on the new row so
-- an update cannot be used to write a row an admin could not insert.
--
-- No DELETE policy, on purpose: a removed venue would drop out of the
-- planner's list with no note, the same default venues, trails and teams have.
--
-- BACKWARD COMPATIBILITY (CLAUDE.md): additive. A new policy that loosens
-- access for admins only; anon and authenticated non-admin access is
-- unchanged, and no column, constraint or function changes.

DO $$ BEGIN
  CREATE POLICY "Admin update" ON public.meeting_venues FOR UPDATE
  USING (
    EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role IN ('admin', 'root_admin'))
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role IN ('admin', 'root_admin'))
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
