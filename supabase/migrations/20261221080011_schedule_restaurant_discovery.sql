-- WEB-BE-088: schedule restaurant-discovery weekly.
--
--   restaurant-discovery  Wednesday 12:37 UTC (06:37 or 07:37 Central)
--
-- COST, because each run is up to 200 paid calls: Places API Nearby Search Pro,
-- $32.00 per 1,000 after 5,000 free a month (Google's price list, last updated
-- 2026-12-16), so at most $6.40 a run and about 870 calls a month. Estimated
-- from the list price, not measured. The function refuses more than 400 calls
-- a run whatever the body asks; {"maxRequests": N} lowers it.
--
-- ORDER. Apply after 20261221080010. If the job fires before the function is
-- deployed it gets a 404 and nothing is spent; check-cron-http reports it.
--
-- Credentials from Vault via public.app_secret(), as 20261121000050 does.
-- Idempotent; a no-op without pg_cron.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping restaurant-discovery schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'restaurant-discovery') THEN
    PERFORM cron.unschedule('restaurant-discovery');
  END IF;

  PERFORM cron.schedule(
    'restaurant-discovery',
    '37 12 * * 3',
    $cron$
    DO $inner$
    DECLARE
      v_url text := public.app_secret('supabase_url');
      v_key text := public.app_secret('service_role_key');
    BEGIN
      IF v_url IS NULL OR v_key IS NULL THEN
        RAISE EXCEPTION 'restaurant-discovery not run: vault secret supabase_url or service_role_key is missing';
      END IF;
      PERFORM net.http_post(
        url     := v_url || '/functions/v1/restaurant-discovery',
        body    := '{}'::jsonb,
        headers := jsonb_build_object(
                     'Authorization', 'Bearer ' || v_key,
                     'Content-Type', 'application/json',
                     'x-trigger-source', 'cron'
                   ),
        timeout_milliseconds := 150000
      );
    END
    $inner$;
    $cron$
  );
END
$$;
