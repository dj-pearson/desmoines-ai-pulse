-- WEB-SEC-095: thirteen destructive or paid SECURITY DEFINER functions are
-- callable with the anon key.
--
-- None of them tests the caller (no auth.uid(), is_admin() or auth.role() in
-- the body), and none was ever revoked. A GRANT adds a privilege and removes
-- none: Postgres gives EXECUTE on every new function to PUBLIC, and Supabase's
-- default privileges add anon and authenticated on top (the same hole
-- 20261015000006 closed for the reminder RPCs). So, with the anon key that
-- ships in the client bundle:
--
--   purge_old_events(integer)        DELETE FROM events older than N months,
--                                    plus ten child tables. N = -1200 puts the
--                                    cutoff 100 years in the future and deletes
--                                    every event.
--   trigger_due_scraping_jobs()      net.http_post with the service-role key:
--   run_scraping_jobs()              fire the scraper (paid Firecrawl/AI calls)
--   run_scraping_jobs_simple()       and the social poster on demand.
--   run_social_media_automation()
--   run_social_media_publishing()
--   claim_scheduled_newsletter_campaigns(integer)
--                                    flips due campaigns to 'sending' and
--                                    returns their unsent body_html.
--   reclaim_stuck_newsletter_campaigns(integer)
--                                    flips 'sending' campaigns back to
--                                    'scheduled' (a resend lever).
--   optimize_database_performance()  dynamic EXECUTE, DELETE, VACUUM/ANALYZE.
--   cleanup_security_logs()          delete audit evidence.
--   cleanup_old_security_logs()
--   process_campaign_lifecycle()     activates, expires and notifies campaigns.
--   regenerate_all_recurring_instances()
--                                    rewrites every recurring event's rows.
--
-- Callers, from grep of src/, ios/, android/, scripts/ and supabase/functions
-- for each name (comments and tests excluded) on 2026-12-06:
--   claim_scheduled_newsletter_campaigns, reclaim_stuck_newsletter_campaigns
--     dispatch-scheduled-newsletters/index.ts:197,211, service-role client
--     (index.ts:187-189).
--   every other function: no client or edge-function caller at all. They run
--     from pg_cron (trigger_due_scraping_jobs, run_scraping_jobs,
--     run_social_media_automation, run_social_media_publishing,
--     purge_old_events, process_campaign_lifecycle,
--     regenerate_all_recurring_instances), or from another SECURITY DEFINER
--     function, which executes as the owner.
-- No shipped web, iOS or Android client calls any of them, so revoking denies
-- nothing a client does and is not a compat-breaking tightening (CLAUDE.md,
-- Backward Compatibility). No in-body is_admin() check was needed.
--
-- The owner always keeps EXECUTE. postgres is granted explicitly anyway, so a
-- cron job scheduled as postgres keeps running even if a function was created
-- under another owner (dashboard SQL editor).
--
-- Each statement is guarded by to_regprocedure, so this runs on a database
-- where an older function never landed (types.ts lists most of them, but
-- several migrations predate the drift baseline).
--
-- Verify after deploy (psql, or the SQL editor):
--   SELECT has_function_privilege('anon', 'public.purge_old_events(integer)', 'EXECUTE');
--   -- false
--   SELECT has_function_privilege('authenticated', 'public.trigger_due_scraping_jobs()', 'EXECUTE');
--   -- false
--   SELECT jobname, username FROM cron.job;
--   -- the scheduled callers still run as postgres
--
-- Pinned by supabase/functions/_tests/definer-ops-rpcs-service-role-only.test.ts,
-- which replays this file in PGlite and fails when a later migration re-grants
-- or drops-and-recreates one of these functions.

DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.purge_old_events(integer)',
    'public.trigger_due_scraping_jobs()',
    'public.run_scraping_jobs()',
    'public.run_scraping_jobs_simple()',
    'public.run_social_media_automation()',
    'public.run_social_media_publishing()',
    'public.claim_scheduled_newsletter_campaigns(integer)',
    'public.reclaim_stuck_newsletter_campaigns(integer)',
    'public.optimize_database_performance()',
    'public.cleanup_security_logs()',
    'public.cleanup_old_security_logs()',
    'public.process_campaign_lifecycle()',
    'public.regenerate_all_recurring_instances()'
  ]
  LOOP
    IF to_regprocedure(sig) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO postgres, service_role', sig);
    ELSE
      RAISE NOTICE 'WEB-SEC-095: % not present, skipped', sig;
    END IF;
  END LOOP;
END $$;

-- purge_old_events: refuse a retention that is not at least one month. A
-- negative or zero value moves the cutoff to today or later. Same signature,
-- same return shape, same body as 20250824015423 apart from the guard and the
-- log strings (plain ASCII). CREATE OR REPLACE keeps the grants set above.
DO $outer$
BEGIN
  IF to_regprocedure('public.purge_old_events(integer)') IS NULL THEN
    RAISE NOTICE 'WEB-SEC-095: purge_old_events not present, guard skipped';
    RETURN;
  END IF;

  EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.purge_old_events(retention_months INTEGER DEFAULT 6)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  cutoff_date DATE;
  events_deleted INTEGER := 0;
  result jsonb;
BEGIN
  IF retention_months IS NULL OR retention_months < 1 THEN
    RAISE EXCEPTION 'purge_old_events: retention_months must be at least 1, got %', retention_months
      USING ERRCODE = '22023';
  END IF;

  cutoff_date := CURRENT_DATE - (retention_months || ' months')::INTERVAL;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'cron_logs') THEN
    INSERT INTO public.cron_logs (message, created_at)
    VALUES ('Starting event purge for events older than ' || cutoff_date, NOW());
  END IF;

  SELECT COUNT(*) INTO events_deleted
  FROM public.events
  WHERE date < cutoff_date;

  DELETE FROM public.event_attendance WHERE event_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.event_photos WHERE event_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.event_reviews WHERE event_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.event_tips WHERE event_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.event_social_metrics WHERE event_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.content_metrics WHERE content_type = 'event' AND content_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.content_performance_metrics WHERE content_type = 'event' AND content_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.content_rating_aggregates WHERE content_type = 'event' AND content_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.trending_scores WHERE content_type = 'event' AND content_id IN (SELECT id FROM public.events WHERE date < cutoff_date);
  DELETE FROM public.user_ratings WHERE content_type = 'event' AND content_id IN (SELECT id FROM public.events WHERE date < cutoff_date);

  DELETE FROM public.events WHERE date < cutoff_date;

  result := jsonb_build_object(
    'status', 'success',
    'cutoff_date', cutoff_date,
    'retention_months', retention_months,
    'events_deleted', events_deleted,
    'message', 'Successfully purged ' || events_deleted || ' events older than ' || cutoff_date,
    'timestamp', NOW()
  );

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'cron_logs') THEN
    INSERT INTO public.cron_logs (message, created_at)
    VALUES ('Event purge completed: ' || events_deleted || ' events deleted (older than ' || cutoff_date || ')', NOW());
  END IF;

  RETURN result;
END;
$$
  $fn$;
END $outer$;
