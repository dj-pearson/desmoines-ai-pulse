-- WEB-SEC-096: enqueue_pseo_generation and log_pseo_generation are callable
-- with the anon key.
--
-- Both are SECURITY DEFINER (20260311000002:72-109) with no caller test and
-- were never revoked, so they kept Postgres's PUBLIC EXECUTE grant plus
-- Supabase's default anon and authenticated grants. The table policies were
-- scoped to service_role in 20260612000001, but a SECURITY DEFINER function
-- runs as its owner and skips them:
--
--   enqueue_pseo_generation(text, text, jsonb, integer, integer)
--     inserts any page_type_id and dimensions JSON into pseo_generation_queue.
--     pseo-batch-worker posted each row to generate-pseo-page, which put the
--     dimension names into the Claude prompt and published the result with a
--     slug built from them: unlimited model spend and attacker-worded pages in
--     the sitemap. It also re-arms a failed row (status back to 'pending').
--   log_pseo_generation(text, text, jsonb, text, integer, integer, integer, numeric)
--     writes any row into the generation audit log the admin page reads.
--
-- The edge-function half of the fix is in the same commit: generate-pseo-page
-- and pseo-batch-worker accept only page types and { dimension, slug } pairs
-- from supabase/functions/_shared/pseoTaxonomy.ts and take every name from it.
--
-- Callers, from grep of src/, ios/, android/, scripts/, supabase/functions and
-- supabase/migrations for both names on 2026-12-06 (types.ts and
-- scripts/db-snapshot.json list them; neither calls them): none. The worker
-- seeds the queue and writes the log with direct table writes under the
-- service-role key. src/pseo/pipeline.ts describes an n8n flow; anything
-- external that calls these RPCs must use the service-role key, which keeps
-- EXECUTE. No shipped web, iOS or Android client calls either, so this denies
-- nothing a client does (CLAUDE.md, Backward Compatibility).
--
-- Guarded by to_regprocedure: the pSEO tables are not provisioned everywhere
-- (20260612000001:42-45 says the same).
--
-- Verify after deploy:
--   SELECT has_function_privilege('anon',
--     'public.enqueue_pseo_generation(text,text,jsonb,integer,integer)', 'EXECUTE');
--   -- false
--   SELECT has_function_privilege('service_role',
--     'public.enqueue_pseo_generation(text,text,jsonb,integer,integer)', 'EXECUTE');
--   -- true
--
-- Pinned by supabase/functions/_tests/pseo-taxonomy-gate.test.ts, which
-- replays this file in PGlite and fails when a later migration grants either
-- function back.

DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.enqueue_pseo_generation(text,text,jsonb,integer,integer)',
    'public.log_pseo_generation(text,text,jsonb,text,integer,integer,integer,numeric)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO postgres, service_role', sig);
    ELSE
      RAISE NOTICE 'WEB-SEC-096: % not present, skipped', sig;
    END IF;
  END LOOP;
END $$;
