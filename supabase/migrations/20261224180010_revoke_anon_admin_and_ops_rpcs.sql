-- WEB-SEC-114: the public key could run admin and maintenance functions.
--
-- Supabase's default privileges give anon and authenticated EXECUTE on every
-- new function in public. The migrations that made these revoked PUBLIC only,
-- which leaves those two grants in place. A read of production on 2026-12-22
-- listed every function below as executable by anon.
--
-- Group 1 guards itself with
--     IF auth.uid() IS NOT NULL AND NOT is_admin() THEN RAISE
-- which means "not signed in" passes: the check was written for the service
-- role, and anon has no uid either. Admins call these from the browser, so
-- authenticated keeps EXECUTE and the guard, which does work for a signed-in
-- user. resolve_closure_review checks is_admin() properly and is here so the
-- grant says what the code means.
--
-- Group 2 has no check at all and no browser or app caller: pg_cron runs them as
-- postgres, the edge functions as service_role, and merge_duplicate_content
-- calls coalesce_restaurant_from_loser as its owner.
--
-- Left alone on purpose: view counters, the *_by_token opt-outs and
-- report_restaurant_closed (signed-out visitors use them); functions that
-- refuse a null auth.uid(); and update_content_rating_aggregate,
-- update_user_reputation and populate_event_live_stats, which only recompute
-- from stored rows and may be called by a trigger that runs as the visitor.
--
-- No object is created or dropped, and no shipped app calls group 2.
-- Rerunnable. Verify:
--   SELECT has_function_privilege('anon', 'public.unmerge_content(uuid)', 'EXECUTE');  -- false

DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.merge_duplicate_content(text,uuid,uuid,numeric,text)',
    'public.unmerge_content(uuid)',
    'public.dismiss_merge_candidate(uuid)',
    'public.decide_moderation(uuid,text)',
    'public.resolve_closure_review(uuid,text,text)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', sig);
    ELSE
      RAISE NOTICE 'WEB-SEC-114: % not present, skipped', sig;
    END IF;
  END LOOP;

  FOREACH sig IN ARRAY ARRAY[
    'public.coalesce_restaurant_from_loser(uuid,uuid)',
    'public.advance_restaurant_openings()',
    'public.bump_newsletter_campaign_counter(uuid,text)',
    'public.aggregate_daily_ad_analytics()',
    'public.aggregate_ad_analytics_for_date(date)',
    'public.generate_recurring_event_instances(uuid,integer)',
    'public.calculate_trending_scores()',
    'public.update_trending_scores()',
    'public.log_security_event(text,uuid,text,text,text,text,text,text,text,jsonb)',
    'public.record_login_attempt(text,text,text,boolean)',
    'public.is_account_locked(text)',
    'public.check_auth_rate_limit(text,text)',
    'public.check_vault_security_status()',
    'public.check_performance_budget(uuid,jsonb)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', sig);
    ELSE
      RAISE NOTICE 'WEB-SEC-114: % not present, skipped', sig;
    END IF;
  END LOOP;
END $$;
