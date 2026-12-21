-- WEB-BE-082: merge the daily copies of ongoing events into one row each.
-- NOT RUN. Writes to production; needs the owner's approval.
--
-- Catch Des Moines lists an ongoing event under every day it runs, and until
-- 2026-12-19 both writers (crawlers/catchdesmoines_crawler.py and
-- firecrawl-scraper) inserted a row per day. The rows carry one end_date, so
-- every copy counted as running: measured 2026-12-19 with anon reads, 364
-- visible running rows for 81 events, and /events/today listing Photos with
-- Santa seven times. The writers are fixed (tier 5 in
-- supabase/functions/_shared/eventDedup.ts and its mirror in the crawler);
-- this removes the copies already stored.
--
-- THE RULE, the same as tier 5. For each title + venue (case and surrounding
-- space ignored), the KEEPER is the earliest-starting visible row that runs
-- over more than one Central day. Every other visible row with that title and
-- venue whose Central day falls inside the keeper's start..end range is a
-- COPY. Rows outside the range, and groups with no multi-day row, are left
-- alone: separate performances on separate days are separate events.
--
-- A KEEPER MUST PASS THE WEB-BE-079 RULE (eventEndDateRule.json version 2,
-- pg_temp.keeps_end_date below, the same function as in the 079 script): a
-- weekly trivia night still carrying its 2028 series end would otherwise
-- swallow every weekly occurrence. The span is passed as at least 15 days so
-- the series words decide for short spans too, as isRunningEvent does in
-- supabase/functions/_shared/sitemapEvents.ts: without that, the second-to-last
-- week of a series counts as running until the last one and would absorb it.
-- (Simulated 2026-12-21: 8 separate performances would have been merged away.)
-- An event that only runs past midnight (12 hours or less) is one night, not a
-- run. RUN THE 079 REPAIR FIRST: the counts differ depending on the order.
--
-- HOW. Each copy goes through public.merge_duplicate_content('event', keeper,
-- copy, ...), the existing admin merge: it repoints saves and other child rows
-- to the keeper, sets is_merged so every list stops showing the copy
-- (applyEventVisibility in src/lib/eventQuery.ts), and logs the pair in
-- content_merges, so public.unmerge_content(merge_id) reverses any one of them.
-- Nothing is deleted.
--
-- Run in psql against production (service role, so auth.uid() is null):
--   1. Run PREVIEW. Record the counts in WEB-BE-082's notes and read the sample.
--   2. Run REPAIR. It prints how many it merged; COMMIT only if that equals
--      copies_to_merge from the preview.
--   3. Run PREVIEW again: copies_to_merge should be 0. A second run of REPAIR
--      after that is a no-op, because merged rows are excluded.

-- PREVIEW ------------------------------------------------------------------
-- The rule, as a session-local function (pg_temp: gone when psql exits, never
-- part of the schema). Run this first, in the same psql session.
CREATE OR REPLACE FUNCTION pg_temp.keeps_end_date(span_days numeric, title text, category text, description text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $rule$
  SELECT span_days <= 14
      OR coalesce(category, '') = 'Festival'
      OR coalesce(title, '') ~* '\m(exhibit|exhibition|on view|installation|gallery|museum|festival|fest|fair|season|lights|holiday light|ice rink|skating)s?\M'
      OR (span_days <= 120
          AND coalesce(title, '') || ' ' || coalesce(description, '') !~* '\m(weekly|monthly|biweekly|bi-weekly|every other week|every 2 weeks|every two weeks)s?\M'
          AND coalesce(title, '') !~* '\m(mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|every monday|every tuesday|every wednesday|every thursday|every friday|every saturday|every sunday)s?\M')
$rule$;

WITH base AS (
  SELECT id, title, venue, date, end_date, event_local_date AS start_day,
         (end_date AT TIME ZONE 'America/Chicago')::date AS end_day,
         lower(btrim(title)) AS t, lower(btrim(venue)) AS v, category, original_description AS description
  FROM public.events
  WHERE NOT coalesce(is_merged, false) AND NOT coalesce(is_hidden, false) AND archived_at IS NULL
),
keepers AS (
  SELECT DISTINCT ON (t, v) id, t, v, start_day, end_day
  FROM base
  WHERE end_day > start_day
    AND end_date - date > interval '12 hours'
    AND pg_temp.keeps_end_date(greatest(end_day - start_day, 15), title, category, description)
  ORDER BY t, v, date, id
),
copies AS (
  SELECT b.id AS copy_id, k.id AS keeper_id, b.title, b.venue, b.start_day, k.start_day AS keeper_start, k.end_day AS keeper_end
  FROM base b
  JOIN keepers k ON k.t = b.t AND k.v = b.v
  WHERE b.id <> k.id AND b.start_day BETWEEN k.start_day AND k.end_day
)
SELECT
  (SELECT count(*) FROM copies)                       AS copies_to_merge,
  (SELECT count(DISTINCT keeper_id) FROM copies)      AS events_with_copies,
  (SELECT count(*) FROM keepers)                      AS multi_day_events;

WITH base AS (
  SELECT id, title, venue, date, end_date, event_local_date AS start_day,
         (end_date AT TIME ZONE 'America/Chicago')::date AS end_day,
         lower(btrim(title)) AS t, lower(btrim(venue)) AS v, category, original_description AS description
  FROM public.events
  WHERE NOT coalesce(is_merged, false) AND NOT coalesce(is_hidden, false) AND archived_at IS NULL
),
keepers AS (
  SELECT DISTINCT ON (t, v) id, t, v, start_day, end_day
  FROM base
  WHERE end_day > start_day
    AND end_date - date > interval '12 hours'
    AND pg_temp.keeps_end_date(greatest(end_day - start_day, 15), title, category, description)
  ORDER BY t, v, date, id
)
SELECT k.id AS keeper_id, min(b.title) AS title, min(b.venue) AS venue,
       k.start_day, k.end_day, count(*) AS copies
FROM base b JOIN keepers k ON k.t = b.t AND k.v = b.v
WHERE b.id <> k.id AND b.start_day BETWEEN k.start_day AND k.end_day
GROUP BY k.id, k.start_day, k.end_day
ORDER BY copies DESC
LIMIT 40;

-- REPAIR -------------------------------------------------------------------
-- -- Needs pg_temp.keeps_end_date from PREVIEW, in the same psql session.
-- BEGIN;
--
-- DO $$
-- DECLARE
--   r RECORD;
--   n integer := 0;
-- BEGIN
--   FOR r IN
--     WITH base AS (
--       SELECT id, title, category, date, end_date, event_local_date AS start_day,
--              (end_date AT TIME ZONE 'America/Chicago')::date AS end_day,
--              lower(btrim(title)) AS t, lower(btrim(venue)) AS v, original_description AS description
--       FROM public.events
--       WHERE NOT coalesce(is_merged, false) AND NOT coalesce(is_hidden, false) AND archived_at IS NULL
--     ),
--     keepers AS (
--       SELECT DISTINCT ON (t, v) id, t, v, start_day, end_day
--       FROM base
--       WHERE end_day > start_day
--         AND end_date - date > interval '12 hours'
--         AND pg_temp.keeps_end_date(greatest(end_day - start_day, 15), title, category, description)
--       ORDER BY t, v, date, id
--     )
--     SELECT b.id AS copy_id, k.id AS keeper_id
--     FROM base b JOIN keepers k ON k.t = b.t AND k.v = b.v
--     WHERE b.id <> k.id AND b.start_day BETWEEN k.start_day AND k.end_day
--   LOOP
--     PERFORM public.merge_duplicate_content('event', r.keeper_id, r.copy_id, 1.0, 'WEB-BE-082 running-event copies');
--     n := n + 1;
--   END LOOP;
--   RAISE NOTICE 'merged % copies', n;
-- END $$;
--
-- -- Compare with copies_to_merge from the preview, then:
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse every merge this made:
--   SELECT public.unmerge_content(id) FROM public.content_merges
--   WHERE decided_by = 'WEB-BE-082 running-event copies';
