-- WEB-SEC-097, slice 1: SECURITY DEFINER RPCs that take a user id from the
-- caller and trust it.
--
-- Each of these runs as its owner, so RLS does not apply inside it, and none
-- compares its p_user_id to auth.uid(). None was ever revoked from PUBLIC,
-- which every new function gets, and Supabase's default privileges add anon
-- and authenticated on top (the hole 20261206000011 closed for the
-- maintenance jobs). With the anon key from the client bundle:
--
--   award_user_xp(uuid, text, integer, text, uuid, jsonb)
--       inserts any number of points for any user: leaderboards and badges
--       are forgeable.
--   update_user_gamification(uuid)       rewrites any user's reputation row.
--   check_calendar_conflicts(uuid, timestamptz, timestamptz)
--       returns titles and times from any user's calendar_events.
--   generate_smart_suggestions(uuid)     writes and deletes any user's rows.
--   get_user_weekly_digest_content(uuid)
--       returns any user's RSVPs and saved events, which WEB-SEC-067 closed
--       on the table itself.
--   get_weekly_digest_recipients()       returns email, name and home
--       coordinates of every digest subscriber.
--   log_admin_action(uuid, text, text, text, text, jsonb, jsonb)
--       writes admin_action_logs rows naming any admin.
--   user_owns_resource(uuid, text, uuid, text)
--       format('... FROM public.%I WHERE id = $1 AND %I = $2') over any table
--       and column: a row-existence oracle that bypasses RLS.
--   user_has_permission(uuid, text), user_meets_role_level(uuid, integer)
--       answer for any user id.
--   clone_event(uuid, date, text)        inserts a public events row with a
--       caller-chosen title. Granted to authenticated, no admin check.
--
-- Callers, from grep of src/, ios/, android/, scripts/ and supabase/functions
-- for each name (comments, tests and types.ts excluded) on 2026-12-06:
--   award_user_xp            src/hooks/useGamification.ts:273, the signed-in
--                            browser client, always with p_user_id = user.id.
--                            No iOS or Android caller.
--   get_user_weekly_digest_content, get_weekly_digest_recipients
--                            send-weekly-digest/index.ts:57,130, service-role
--                            client (index.ts:53).
--   user_has_permission, user_owns_resource
--                            _shared/securityLayers.ts:208,252, called with
--                            the client the edge function passes in; the one
--                            user, create-campaign-checkout, passes a
--                            service-role client (index.ts:62-65).
--   update_user_gamification only from award_user_xp, which executes as the
--                            owner, so the revoke does not reach it.
--   check_calendar_conflicts, generate_smart_suggestions, log_admin_action,
--   user_meets_role_level, clone_event
--                            no caller anywhere.
--
-- So:
--   * award_user_xp keeps its signature and return type and gains two checks:
--     a caller that is not the service role may only award itself
--     (42501), and p_points must equal the server's value for
--     p_activity_type (22023). The values are the ones the web client sends
--     today (useFavorites.ts:80, Gamification.tsx XP_ACTIVITIES and its demo
--     button), so no shipped call is refused. EXECUTE stays with
--     authenticated and service_role; PUBLIC and anon lose it.
--   * every other function is revoked from PUBLIC, anon and authenticated and
--     granted to postgres and service_role. No shipped web, iOS or Android
--     client calls one, so this denies nothing a client does and is not a
--     compat-breaking tightening (CLAUDE.md, Backward Compatibility).
--     clone_event is revoked rather than given an is_admin() check, because
--     no admin screen calls it; whoever wires one adds the check and the
--     grant together.
--
-- Each statement is guarded by to_regprocedure, so this runs where an older
-- function never landed.
--
-- Manual check after deploy (psql or the SQL editor):
--   BEGIN;
--   SET LOCAL role anon;
--   SELECT public.award_user_xp('00000000-0000-0000-0000-000000000001', 'x', 1000000);
--   -- ERROR: permission denied for function award_user_xp
--   ROLLBACK;
--   SELECT has_function_privilege('anon', 'public.user_owns_resource(uuid,text,uuid,text)', 'EXECUTE');
--   -- false
--
-- Pinned by supabase/functions/_tests/definer-rpcs-caller-user-id.test.ts,
-- which replays this file in PGlite.

DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.update_user_gamification(uuid)',
    'public.check_calendar_conflicts(uuid,timestamptz,timestamptz)',
    'public.generate_smart_suggestions(uuid)',
    'public.get_user_weekly_digest_content(uuid)',
    'public.get_weekly_digest_recipients()',
    'public.log_admin_action(uuid,text,text,text,text,jsonb,jsonb)',
    'public.user_owns_resource(uuid,text,uuid,text)',
    'public.user_has_permission(uuid,text)',
    'public.user_meets_role_level(uuid,integer)',
    'public.clone_event(uuid,date,text)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO postgres, service_role', sig);
    ELSE
      RAISE NOTICE 'WEB-SEC-097: % not present, skipped', sig;
    END IF;
  END LOOP;
END $$;

-- award_user_xp: same signature, same return type, same body as
-- 20250805010931 apart from the two checks. CREATE OR REPLACE only where it
-- already exists, since a fresh CREATE would carry the PUBLIC grant again.
DO $outer$
BEGIN
  IF to_regprocedure('public.award_user_xp(uuid,text,integer,text,uuid,jsonb)') IS NULL THEN
    RAISE NOTICE 'WEB-SEC-097: award_user_xp not present, skipped';
    RETURN;
  END IF;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.award_user_xp(
  p_user_id uuid,
  p_activity_type text,
  p_points integer,
  p_content_type text DEFAULT NULL,
  p_content_id uuid DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_allowed integer;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND (auth.uid() IS NULL OR p_user_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'award_user_xp: XP can only be awarded to the signed-in user'
      USING ERRCODE = '42501';
  END IF;

  -- The server decides what an activity is worth. Keep in step with the web
  -- callers: useFavorites.ts and Gamification.tsx.
  SELECT v.points INTO v_allowed
  FROM (VALUES
    ('favorite_event', 10),
    ('share_event', 20),
    ('visit_restaurant', 25),
    ('demo_activity', 25),
    ('upload_photo', 30),
    ('attend_event', 40),
    ('write_review', 50)
  ) AS v(activity_type, points)
  WHERE v.activity_type = p_activity_type;

  IF v_allowed IS NULL OR p_points IS DISTINCT FROM v_allowed THEN
    RAISE EXCEPTION 'award_user_xp: % is not worth % points', p_activity_type, p_points
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.user_activities (
    user_id, activity_type, content_type, content_id, points_earned, metadata
  ) VALUES (
    p_user_id, p_activity_type, p_content_type, p_content_id, p_points, p_metadata
  );

  PERFORM public.update_user_gamification(p_user_id);
END;
$$;
$fn$;

  REVOKE EXECUTE ON FUNCTION public.award_user_xp(uuid, text, integer, text, uuid, jsonb) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.award_user_xp(uuid, text, integer, text, uuid, jsonb) TO authenticated, service_role;
END $outer$;
