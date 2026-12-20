-- WEB-BE-079: null end_date where it is a series end, not the event's end.
-- NOT RUN. Writes to production; needs the owner's approval (prd.json note).
--
-- Catch Des Moines gives each weekly occurrence the date its series ends, so a
-- trivia night that started last Tuesday "ends" in 2028 and stays listed as
-- running. The 2026-11-29 audit measured 335 visible rows with a past start
-- and a future end_date, 269 of them spanning more than 30 days.
--
-- The rule is supabase/functions/_shared/eventEndDateRule.json (version 2),
-- which the crawler applies at ingest from 2026-12-19. pg_temp.keeps_end_date
-- below is that rule written once more in SQL, because this runs once. In
-- order: a span of at most 14 days is kept; a Festival, or a title naming an
-- exhibit, festival, fair or season, is kept at any span; a title or
-- description saying weekly or monthly ("Recurring weekly on Tuesday until
-- ...") or a weekday plural in the title loses the end; anything else is kept
-- up to 120 days. That keeps Photos with Santa (daily for 27 days) and a
-- month-long holiday pop-up, which a flat 14-day cut would have broken. If the
-- JSON changes before this runs, change the function to match.
--
-- Run in psql against production:
--   1. Run the PREVIEW block. Record the count and read the sample.
--   2. If the sample is all series rows, run the REPAIR block. It runs in one
--      transaction and prints the count it changed; COMMIT only if it matches
--      the preview count.
--   3. Re-run the PREVIEW block: it should return 0. Put both counts in the
--      WEB-BE-079 notes in prd.json.
--
-- Guarded: only rows the rule still rejects change, and a NULL end_date is
-- never rejected, so a re-run is a no-op. The old value is kept in a backup table
-- first, so the repair can be reversed.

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

WITH series AS (
  SELECT id, title, category, date, end_date,
         round(extract(epoch FROM (end_date - date)) / 86400) AS span_days,
         is_hidden
  FROM public.events
  WHERE end_date IS NOT NULL
    AND NOT pg_temp.keeps_end_date(extract(epoch FROM (end_date - date)) / 86400, title, category, original_description)
)
SELECT
  (SELECT count(*) FROM series)                                    AS rows_to_null,
  (SELECT count(*) FROM series WHERE NOT is_hidden AND date < now()) AS visible_with_past_start,
  (SELECT count(*) FROM series WHERE span_days > 30)                AS spanning_over_30_days;

SELECT id, title, category, date, end_date,
       round(extract(epoch FROM (end_date - date)) / 86400) AS span_days,
       left(original_description, 80) AS description
FROM public.events
WHERE end_date IS NOT NULL
  AND NOT pg_temp.keeps_end_date(extract(epoch FROM (end_date - date)) / 86400, title, category, original_description)
ORDER BY span_days DESC
LIMIT 40;

-- Rows the rule KEEPS despite a span over 14 days. Read these too: a keep that
-- is really a series means the rule needs a change before the repair.
SELECT id, title, category, date, end_date,
       round(extract(epoch FROM (end_date - date)) / 86400) AS span_days,
       left(original_description, 80) AS description
FROM public.events
WHERE end_date IS NOT NULL
  AND end_date > date + interval '14 days'
  AND pg_temp.keeps_end_date(extract(epoch FROM (end_date - date)) / 86400, title, category, original_description)
ORDER BY span_days DESC
LIMIT 40;

-- REPAIR -------------------------------------------------------------------
-- -- Needs pg_temp.keeps_end_date from PREVIEW, in the same psql session.
-- BEGIN;
--
-- CREATE TABLE IF NOT EXISTS public._backup_web_be_079_end_dates AS
--   SELECT id, end_date, now() AS backed_up_at FROM public.events WHERE false;
-- -- public tables are reachable through PostgREST; RLS with no policy keeps
-- -- this one service-role only, as the rls-config audit expects.
-- ALTER TABLE public._backup_web_be_079_end_dates ENABLE ROW LEVEL SECURITY;
--
-- INSERT INTO public._backup_web_be_079_end_dates (id, end_date, backed_up_at)
-- SELECT id, end_date, now()
-- FROM public.events
-- WHERE end_date IS NOT NULL
--   AND NOT pg_temp.keeps_end_date(extract(epoch FROM (end_date - date)) / 86400, title, category, original_description);
--
-- UPDATE public.events e
-- SET end_date = NULL
-- FROM public._backup_web_be_079_end_dates b
-- WHERE b.id = e.id
--   AND e.end_date IS NOT NULL
--   AND NOT pg_temp.keeps_end_date(extract(epoch FROM (e.end_date - e.date)) / 86400, e.title, e.category, e.original_description);
--
-- -- Compare this count with rows_to_null from the preview, then:
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e SET end_date = b.end_date
--   FROM public._backup_web_be_079_end_dates b WHERE b.id = e.id;
