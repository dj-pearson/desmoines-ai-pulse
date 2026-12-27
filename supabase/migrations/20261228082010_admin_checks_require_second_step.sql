-- WEB-AUTH-013: an admin who turned two-step sign-in on is not an admin to the
-- database until the session has passed the second step.
--
-- signInWithPassword returns a usable access token (aal1) before any code is
-- asked for. The web app holds that session back, and requireAdminOrApiKey and
-- assign-role refuse it, but PostgREST did not: every is_admin() policy
-- answered an aal1 token as an admin. Someone with a stolen admin password and
-- no code could read and write all of it with curl.
--
-- WHAT CHANGES
--   1. session_owes_second_step(): the caller has a verified auth.mfa_factors
--      row and the token's aal claim is not aal2.
--   2. is_admin(), is_admin_or_root(), is_admin_or_sales(), is_crm_admin() and
--      user_has_role_or_higher() about the caller themselves say no while that
--      is true. user_has_role_or_higher() about somebody else is unchanged.
--   3. The 92 policies and 4 functions that read the role inline move to
--      is_admin(), or keep their own lookup and add the check. Production does
--      not match the migration files table for table
--      (scripts/check-migration-drift.mjs), so each is changed only if present.
--
-- WHO IS AFFECTED: an admin, moderator or sales user with a verified factor on
-- a session with no code. Nobody without a factor, at any level, and nobody's
-- access to their own rows. An installed app build with no code prompt loses
-- admin access for such a user; no shipped build performs an admin action.
--
-- ONE SMALL WIDENING, on purpose: is_admin() also accepts profiles.user_role,
-- the legacy grant that 136 other policies already honour. A policy moved here
-- now agrees with them. guard_profile_protected_columns() stops a user writing
-- that column on their own row.
--
-- Safe to run twice.

DO $preflight$
BEGIN
  IF to_regclass('auth.mfa_factors') IS NULL
     OR NOT has_table_privilege('auth.mfa_factors', 'SELECT') THEN
    -- Going on would make is_admin() raise for every admin.
    RAISE EXCEPTION 'This role cannot read auth.mfa_factors, which the second-step check needs';
  END IF;
  -- Supabase turns row security on for auth tables and gives them no policies.
  -- An owner it applies to would find no factors and let everyone through.
  IF row_security_active('auth.mfa_factors') THEN
    RAISE EXCEPTION 'Row security hides auth.mfa_factors from this role, so the second-step check would always pass';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.session_owes_second_step()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal', '') <> 'aal2'
     AND EXISTS (
       SELECT 1 FROM auth.mfa_factors f
       WHERE f.user_id = auth.uid() AND f.status::text = 'verified'
     );
$$;

COMMENT ON FUNCTION public.session_owes_second_step() IS
  'True when the caller has a verified two-step factor and this session has not passed it (aal is not aal2). WEB-AUTH-013.';

-- Policies that apply to anon evaluate it too, and a policy that calls a
-- function the role cannot execute is an error rather than a refusal. It only
-- ever answers about the caller's own session.
REVOKE ALL ON FUNCTION public.session_owes_second_step() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.session_owes_second_step() TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Canonical source of truth, then the legacy grant on the profile.
  IF EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid()
      AND role IN ('admin', 'root_admin')
  ) OR EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id = auth.uid()
      AND user_role IN ('admin', 'root_admin')
  ) THEN
    -- Asked last, so only admins pay for the factor lookup.
    RETURN NOT public.session_owes_second_step();
  END IF;

  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.user_has_role_or_higher(p_user_id uuid, p_min_role user_role)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
DECLARE
  user_role_enum user_role;
  role_hierarchy INTEGER;
  min_role_hierarchy INTEGER;
BEGIN
  -- user_roles first, profiles as fallback.
  SELECT role INTO user_role_enum
  FROM public.user_roles
  WHERE user_id = p_user_id
  ORDER BY
    CASE role
      WHEN 'root_admin' THEN 5
      WHEN 'admin' THEN 4
      WHEN 'moderator' THEN 3
      WHEN 'user' THEN 2
      ELSE 1
    END DESC
  LIMIT 1;

  IF user_role_enum IS NULL THEN
    SELECT user_role INTO user_role_enum
    FROM public.profiles
    WHERE user_id = p_user_id;
  END IF;

  IF user_role_enum IS NULL THEN
    user_role_enum := 'user';
  END IF;

  role_hierarchy := CASE user_role_enum
    WHEN 'root_admin' THEN 5
    WHEN 'admin' THEN 4
    WHEN 'moderator' THEN 3
    WHEN 'user' THEN 2
    ELSE 1
  END;

  -- The caller's own elevated role waits for the second step. A question about
  -- another user (or from the service role, which has no uid) does not.
  IF role_hierarchy > 2
     AND p_user_id IS NOT DISTINCT FROM auth.uid()
     AND public.session_owes_second_step() THEN
    role_hierarchy := 2;
  END IF;

  min_role_hierarchy := CASE p_min_role
    WHEN 'root_admin' THEN 5
    WHEN 'admin' THEN 4
    WHEN 'moderator' THEN 3
    WHEN 'user' THEN 2
    ELSE 1
  END;

  RETURN role_hierarchy >= min_role_hierarchy;
END;
$func$;

-- The other helpers, where they exist. Replaced, never created: a database
-- without one has nothing that calls it.
DO $helpers$
BEGIN
  IF to_regprocedure('public.is_admin_or_root()') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.is_admin_or_root()
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
    AS 'SELECT public.is_admin()';
  END IF;

  IF to_regprocedure('public.is_admin_or_sales()') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.is_admin_or_sales()
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
    AS $f$
      SELECT EXISTS (
        SELECT 1 FROM public.user_roles
        WHERE user_id = auth.uid() AND role::text IN ('admin', 'root_admin', 'sales')
      ) AND NOT public.session_owes_second_step();
    $f$;
  END IF;

  IF to_regprocedure('public.is_crm_admin()') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.is_crm_admin()
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
    AS $f$
      SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = auth.uid() AND user_role::text IN ('admin', 'root_admin', 'moderator')
      ) AND NOT public.session_owes_second_step();
    $f$;
  END IF;
END
$helpers$;

-- SECURITY DEFINER functions with their own copy of the role lookup. Only the
-- lookup changes, so the rest of each body stays whatever is live.
DO $functions$
DECLARE
  r record;
  v_def text;
  -- EXISTS ( SELECT 1 FROM [public.]user_roles [alias] WHERE <x>user_id =
  -- auth.uid()|v_user AND <x>role IN (...)|= ANY (ARRAY[...]) )
  c_lookup CONSTANT text :=
    'EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+public\.user_roles(?:\s+r)?\s+WHERE\s+(?:\w+\.)?user_id\s*=\s*(?:auth\.uid\(\)|v_user)\s+'
    || 'AND\s+(?:\w+\.)?role\s*(?:IN\s*\(\s*''admin''\s*,\s*''root_admin''\s*\)|=\s*ANY\s*\(\s*ARRAY\[\s*''admin''::user_role\s*,\s*''root_admin''::user_role\s*\]\s*\))\s*\)';
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS signature
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('get_listing_owner_stats', 'list_unclaimed_listings_by_views',
                        'get_security_events', 'get_security_stats')
      AND p.prosrc ~ 'user_roles'
  LOOP
    v_def := regexp_replace(pg_get_functiondef(r.oid), c_lookup, 'public.is_admin()', 'gi');
    IF v_def ~ 'user_roles' THEN
      RAISE EXCEPTION '% still reads user_roles; its live body is not the one in the migrations', r.signature;
    END IF;
    EXECUTE v_def;
  END LOOP;
END
$functions$;

-- Policies that look the role up inline. Named one by one so
-- check-identity-read-policies.mjs can read what each becomes. Each is touched
-- only where it exists, still reads the role, and has no OR: a live policy that
-- grew another way in is left alone and named by the last block.
--
-- ALTER POLICY locks its table for a moment. lock_timeout makes this give up
-- rather than queue behind a long read; the file can be run again.

-- Read, update, delete and ALL.
DO $using_admin$
DECLARE
  t text;
  parts text[];
BEGIN
  PERFORM set_config('lock_timeout', '10s', true);
  FOREACH t IN ARRAY ARRAY[
    'ad_rate_card:Admins can manage rate card',
    'admin_action_logs:Only admins can view admin action logs',
    'agent_action_approvals:agent_approvals_admin_read',
    'agent_action_approvals:agent_approvals_admin_update',
    'agent_action_log:agent_action_log_admin_read',
    'agent_audit_log:agent_audit_log_admin_read',
    'agent_quality_scores:agent_quality_admin_read',
    'agent_registry:Admin-only delete for agent registry',
    'agent_registry:Admin-only read for agent registry',
    'agent_registry:Admin-only update for agent registry',
    'agent_tasks:agent_tasks_admin_read',
    'agent_tasks:agent_tasks_admin_update',
    'backup_checks:backup_checks_admin_read',
    'blocked_email_domains:Admins can delete blocked email domains',
    'blocked_email_domains:Admins can view blocked email domains',
    'blocked_ips:Admins can manage blocked IPs',
    'ci_runs:ci_runs_admin_read',
    'community_challenges:Admins can manage challenges',
    'content_link_checks:link_checks_admin_read',
    'content_metrics:Admins can view content metrics',
    'cron_health_snapshot:Admins can view cron health',
    'csp_violation_logs:Only admins can view CSP violations',
    'curated_itineraries:Admins can manage itineraries',
    'data_quality_issues:dq_issues_admin_read',
    'data_quality_snapshots:dq_snapshots_admin_read',
    'deal_redemptions:Admins read all redemptions',
    'deals:Admins can manage all deals',
    'edge_function_metrics:edge_metrics_admin_read',
    'error_events:error_events_admin_read',
    'experiment_assignments:Admins can read all experiment assignments',
    'failed_auth_attempts:Only admins can view failed auth attempts',
    'failed_login_attempts:Admins can view all login attempts',
    'failed_login_attempts:Admins can view failed login attempts',
    'feature_flags:Admin-only delete for feature flags',
    'feature_flags:Admin-only update for feature flags',
    'feature_flags:Admins can view all feature flags',
    'guide_requests:Admin read',
    'guide_requests:Admin update',
    'image_optimization_queue:Admins can view the optimization queue',
    'login_activity:Admins can view all login activity',
    'ops_notification_log:ops_notification_admin_read',
    'password_policies:Only admins can modify password policies',
    'permission_definitions:Admins can view permission definitions',
    'provider_budgets:provider_budgets_admin_read',
    'provider_usage:provider_usage_admin_read',
    'pseo_generation_log:Admin read log',
    'pseo_generation_queue:Admin read queue',
    'rfp_submissions:Admin read RFPs',
    'rfp_submissions:Admin update RFPs',
    'role_definitions:Admins can view role definitions',
    'role_permissions:Admins can view role permissions',
    'scene_updates:Admin delete scene updates',
    'scene_updates:Admin update scene updates',
    'scraping_jobs:Admins can delete scraping jobs',
    'scraping_jobs:Admins can read all scraping jobs',
    'scraping_jobs:Admins can update scraping jobs',
    'seasonal_guides:Admin full access',
    'security_audit_logs:Admins can view security audit logs',
    'security_audit_logs:Only admins can view security audit logs',
    'session_policies:Only admins can modify session policies',
    'social_media_automation_settings:Admin access only for automation settings',
    'social_media_schedules:Admins can manage social media schedules',
    'sponsored_listing_links:Admins can read all sponsored links',
    'sponsored_listing_links:Admins full access to sponsored links',
    'system_settings:Only admins can manage system settings',
    'teams:Admin update',
    'trails:Admin update',
    'uptime_probes:uptime_probes_admin_read',
    'user_submitted_events:Admins can update all submissions',
    'user_submitted_events:Admins can view all submissions',
    'venues:Admin update',
    'voting_categories:Admin update voting categories'
  ] LOOP
    parts := string_to_array(t, ':');
    IF EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = parts[1] AND policyname = parts[2]
        AND concat(qual, with_check) ~ 'user_roles|profiles\.user_role'
        AND concat(qual, with_check) !~ 'session_owes_second_step| OR '
    ) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (public.is_admin())', parts[2], parts[1]);
    END IF;
  END LOOP;
END
$using_admin$;

-- Insert.
DO $check_admin$
DECLARE
  t text;
  parts text[];
BEGIN
  PERFORM set_config('lock_timeout', '10s', true);
  FOREACH t IN ARRAY ARRAY[
    'agent_registry:Admin-only insert for agent registry',
    'blocked_email_domains:Admins can insert blocked email domains',
    'deals:Admins can insert deals',
    'feature_flags:Admin-only insert for feature flags',
    'meeting_venues:Admin insert',
    'scene_updates:Admin insert scene updates',
    'scraping_jobs:Admins can insert scraping jobs',
    'teams:Admin insert',
    'trails:Admin insert',
    'venues:Admin insert',
    'voting_categories:Admin insert voting categories'
  ] LOOP
    parts := string_to_array(t, ':');
    IF EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = parts[1] AND policyname = parts[2]
        AND concat(qual, with_check) ~ 'user_roles|profiles\.user_role'
        AND concat(qual, with_check) !~ 'session_owes_second_step| OR '
    ) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I WITH CHECK (public.is_admin())', parts[2], parts[1]);
    END IF;
  END LOOP;
END
$check_admin$;

-- Those that spell out both halves.
DO $both_admin$
DECLARE
  t text;
  parts text[];
BEGIN
  PERFORM set_config('lock_timeout', '10s', true);
  FOREACH t IN ARRAY ARRAY[
    'blocked_email_domains:Admins can update blocked email domains',
    'meeting_venues:Admin update',
    'weekend_guides:Only admins can modify weekend guides'
  ] LOOP
    parts := string_to_array(t, ':');
    IF EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = parts[1] AND policyname = parts[2]
        AND concat(qual, with_check) ~ 'user_roles|profiles\.user_role'
        AND concat(qual, with_check) !~ 'session_owes_second_step| OR '
    ) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (public.is_admin()) WITH CHECK (public.is_admin())', parts[2], parts[1]);
    END IF;
  END LOOP;
END
$both_admin$;

-- root_admin only: is_admin() would let an admin in, so the lookup stays.
DO $using_root$
DECLARE
  t text;
  parts text[];
BEGIN
  PERFORM set_config('lock_timeout', '10s', true);
  FOREACH t IN ARRAY ARRAY[
    'permission_definitions:Only root_admin can modify permission definitions',
    'role_definitions:Only root_admin can modify role definitions',
    'role_permissions:Only root_admin can modify role permissions',
    'security_settings:Only root admins can manage security settings',
    'whitelisted_ips:Root admins can manage IP whitelist'
  ] LOOP
    parts := string_to_array(t, ':');
    IF EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = parts[1] AND policyname = parts[2]
        AND concat(qual, with_check) ~ 'user_roles|profiles\.user_role'
        AND concat(qual, with_check) !~ 'session_owes_second_step| OR '
    ) THEN
      EXECUTE format($p$ALTER POLICY %I ON public.%I USING (EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role::text = 'root_admin') AND NOT public.session_owes_second_step())$p$, parts[2], parts[1]);
    END IF;
  END LOOP;
END
$using_root$;

-- Moderators too: is_admin() would keep them out.
DO $check_moderator$
DECLARE
  t text;
  parts text[];
BEGIN
  PERFORM set_config('lock_timeout', '10s', true);
  FOREACH t IN ARRAY ARRAY[
    'admin_action_logs:Moderators can insert admin action logs'
  ] LOOP
    parts := string_to_array(t, ':');
    IF EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = parts[1] AND policyname = parts[2]
        AND concat(qual, with_check) ~ 'user_roles|profiles\.user_role'
        AND concat(qual, with_check) !~ 'session_owes_second_step| OR '
    ) THEN
      EXECUTE format($p$ALTER POLICY %I ON public.%I WITH CHECK (EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role::text IN ('moderator', 'admin', 'root_admin')) AND NOT public.session_owes_second_step())$p$, parts[2], parts[1]);
    END IF;
  END LOOP;
END
$check_moderator$;

-- Whatever still decides by role without the check exists only in the live
-- database. Name it rather than guess at it.
DO $leftover$
DECLARE
  v_left text;
BEGIN
  SELECT string_agg(format('%s.%s "%s"', schemaname, tablename, policyname), ', ')
    INTO v_left
  FROM pg_policies
  WHERE schemaname IN ('public', 'storage')
    AND concat(qual, with_check) ~ 'FROM (public\.)?user_roles|profiles\.user_role'
    AND concat(qual, with_check) !~ 'session_owes_second_step';
  IF v_left IS NOT NULL THEN
    RAISE WARNING 'Policies that still read a role without the second-step check: %', v_left;
  END IF;
END
$leftover$;
