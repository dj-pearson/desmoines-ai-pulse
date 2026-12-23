-- WEB-BE-080: the event lifecycle hides and purges on when an event ENDS.
--
-- hide_stale_events and archive_and_purge_events (20260612000013) compared the
-- START date, so an exhibit open October to January was hidden 30 days in.
-- Measured with anon reads on 2026-12-22: 193 hidden rows are still running.
--
-- WHY NOT A BARE COALESCE(end_date, date). Weekly listings still carry the end
-- of their SERIES in end_date (trivia nights "ending" in 2028) until the owner
-- runs scripts/web-be-079-repair-series-end-dates.sql. A bare COALESCE would
-- keep each past occurrence visible for years. event_effective_end() applies
-- the WEB-BE-079 rule (_shared/eventEndDateRule.json, version 2) first: a
-- series end counts as no end, and the row ages from its start as it does
-- today. So this is safe before or after that repair.
--
-- Additive: same names, arguments, return keys and defaults. Nothing dropped.
--
-- ORDER. Apply before cleanup-old-events is deployed (the normal release
-- order). Either order works: until stale_events exists the function selects
-- by start date, which is what the old purge deletes by.
--
-- Pinned by supabase/functions/_tests/event-lifecycle-effective-end.test.ts,
-- which runs these functions in PGlite and compares the rule with the
-- TypeScript one word by word.

CREATE OR REPLACE FUNCTION public.event_effective_end(
  p_start timestamptz,
  p_end timestamptz,
  p_title text,
  p_category text,
  p_description text
)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_end IS NULL OR p_end <= p_start THEN p_start
    WHEN p_end - p_start <= interval '14 days' THEN p_end
    WHEN coalesce(p_category, '') = 'Festival' THEN p_end
    WHEN coalesce(p_title, '') ~* '\m(exhibit|exhibition|on view|installation|gallery|museum|festival|fest|fair|season|lights|holiday light|ice rink|skating)s?\M' THEN p_end
    WHEN coalesce(p_title, '') || ' ' || coalesce(p_description, '') ~* '\m(weekly|monthly|biweekly|bi-weekly|every other week|every 2 weeks|every two weeks)s?\M' THEN p_start
    WHEN coalesce(p_title, '') ~* '\m(mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|every monday|every tuesday|every wednesday|every thursday|every friday|every saturday|every sunday)s?\M' THEN p_start
    WHEN p_end - p_start <= interval '120 days' THEN p_end
    ELSE p_start
  END
$$;

COMMENT ON FUNCTION public.event_effective_end(timestamptz, timestamptz, text, text, text) IS
  'WEB-BE-080: when an event ends: end_date, unless _shared/eventEndDateRule.json says it is a series end, then the start.';

-- The one selection hide, purge and the edge function's image cleanup share.
-- The image cleanup runs before the purge: if it picked rows by start date it
-- would delete the pictures of exhibits the purge now keeps.
CREATE OR REPLACE FUNCTION public.stale_events(p_older_than_days integer)
RETURNS SETOF public.events
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT e.*
  FROM public.events e
  WHERE public.event_effective_end(e.date, e.end_date, e.title, e.category, e.original_description)
        < CURRENT_DATE - p_older_than_days
$$;

COMMENT ON FUNCTION public.stale_events(integer) IS
  'WEB-BE-080: events that ended more than p_older_than_days ago. Used by hide_stale_events, archive_and_purge_events and the cleanup-old-events edge function.';

CREATE OR REPLACE FUNCTION public.hide_stale_events(hide_after_days INTEGER DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  hidden_count INTEGER := 0;
BEGIN
  -- Admin or service-role only (service role -> auth.uid() NULL -> allowed).
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'hide_stale_events: admin privileges required';
  END IF;

  -- Only rows never auto-hidden (hidden_at IS NULL), so an admin restore
  -- through unhide_stale_event, which leaves hidden_at set, is not undone.
  UPDATE public.events e
  SET is_hidden = true, hidden_at = now()
  WHERE e.is_hidden = false
    AND e.hidden_at IS NULL
    AND e.id IN (SELECT s.id FROM public.stale_events(hide_after_days) s);

  GET DIAGNOSTICS hidden_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'status', 'success',
    'cutoff_date', CURRENT_DATE - hide_after_days,
    'hide_after_days', hide_after_days,
    'events_hidden', hidden_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_and_purge_events(delete_after_days INTEGER DEFAULT 180)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  stale_ids UUID[];
  archived_count INTEGER := 0;
  deleted_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'archive_and_purge_events: admin privileges required';
  END IF;

  -- One list for the snapshot, the children and the events.
  SELECT coalesce(array_agg(s.id), '{}') INTO stale_ids
  FROM public.stale_events(delete_after_days) s;

  -- Snapshot before delete (idempotent: a re-run won't duplicate rows).
  INSERT INTO public.event_archive (id, title, source_url, date, location, venue, category, archive_reason)
  SELECT id, title, source_url, date, location, venue, category, 'lifecycle_purge'
  FROM public.events
  WHERE id = ANY(stale_ids)
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS archived_count = ROW_COUNT;

  DELETE FROM public.event_attendance WHERE event_id = ANY(stale_ids);
  DELETE FROM public.event_photos WHERE event_id = ANY(stale_ids);
  DELETE FROM public.event_reviews WHERE event_id = ANY(stale_ids);
  DELETE FROM public.event_tips WHERE event_id = ANY(stale_ids);
  DELETE FROM public.event_social_metrics WHERE event_id = ANY(stale_ids);
  DELETE FROM public.content_metrics WHERE content_type = 'event' AND content_id = ANY(stale_ids);
  DELETE FROM public.content_performance_metrics WHERE content_type = 'event' AND content_id = ANY(stale_ids);
  DELETE FROM public.content_rating_aggregates WHERE content_type = 'event' AND content_id = ANY(stale_ids);
  DELETE FROM public.trending_scores WHERE content_type = 'event' AND content_id = ANY(stale_ids);
  DELETE FROM public.user_ratings WHERE content_type = 'event' AND content_id = ANY(stale_ids);

  DELETE FROM public.events WHERE id = ANY(stale_ids);
  GET DIAGNOSTICS deleted_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'status', 'success',
    'cutoff_date', CURRENT_DATE - delete_after_days,
    'delete_after_days', delete_after_days,
    'events_archived', archived_count,
    'events_deleted', deleted_count
  );
END;
$$;

-- Grants. 20260612000013 revoked these from PUBLIC only; Supabase's default
-- privileges also grant anon EXECUTE on every new function, and the in-body
-- check lets a NULL auth.uid() through, which is what an anon call has. So the
-- public key could purge events (the hole 20261206000011 closed for thirteen
-- others). Admins (authenticated) and the service role keep EXECUTE; no client
-- calls any of the three by RPC.
REVOKE ALL ON FUNCTION public.hide_stale_events(INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_and_purge_events(INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.unhide_stale_event(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stale_events(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.event_effective_end(timestamptz, timestamptz, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stale_events(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.event_effective_end(timestamptz, timestamptz, text, text, text) TO service_role;

-- monthly-event-purge (0 2 1 * *, 20250823014707) goes. It ran
-- purge_old_events(6), which deletes by start date at six months with no
-- event_archive snapshot: it would delete a long exhibit while it is open, and
-- it duplicates event-lifecycle-cleanup (nightly), which archives first.
-- purge_old_events itself stays; no schedule calls it after this.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed; no monthly-event-purge to unschedule';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'monthly-event-purge') THEN
    PERFORM cron.unschedule('monthly-event-purge');
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';
