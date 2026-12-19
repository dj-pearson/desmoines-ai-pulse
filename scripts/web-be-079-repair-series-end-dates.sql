-- WEB-BE-079: null end_date where it is a series end, not the event's end.
-- NOT RUN. Writes to production; needs the owner's approval (prd.json note).
--
-- Catch Des Moines gives each weekly occurrence the date its series ends, so a
-- trivia night that started last Tuesday "ends" in 2028 and stays listed as
-- running. The 2026-11-29 audit measured 335 visible rows with a past start
-- and a future end_date, 269 of them spanning more than 30 days.
--
-- The rule is supabase/functions/_shared/eventEndDateRule.json, which the
-- crawler applies at ingest from 2026-12-19. The predicate below is that rule
-- written once more in SQL, because this runs once: more than 14 days, not the
-- Festival category, and no exhibit / festival / fair / season word in the
-- title. If the JSON changes before this runs, change the list here to match.
--
-- Run in psql against production:
--   1. Run the PREVIEW block. Record the count and read the sample.
--   2. If the sample is all series rows, run the REPAIR block. It runs in one
--      transaction and prints the count it changed; COMMIT only if it matches
--      the preview count.
--   3. Re-run the PREVIEW block: it should return 0. Put both counts in the
--      WEB-BE-079 notes in prd.json.
--
-- Guarded: only rows whose end_date is still more than 14 days after date
-- change, so a re-run is a no-op. The old value is kept in a backup table
-- first, so the repair can be reversed.

-- PREVIEW ------------------------------------------------------------------
WITH series AS (
  SELECT id, title, category, date, end_date,
         round(extract(epoch FROM (end_date - date)) / 86400) AS span_days,
         is_hidden
  FROM public.events
  WHERE end_date IS NOT NULL
    AND end_date > date + interval '14 days'
    AND coalesce(category, '') <> 'Festival'
    AND title !~* '\m(exhibit|exhibition|on view|installation|gallery|museum|festival|fest|fair|season|lights|holiday light|ice rink|skating)s?\M'
)
SELECT
  (SELECT count(*) FROM series)                                    AS rows_to_null,
  (SELECT count(*) FROM series WHERE NOT is_hidden AND date < now()) AS visible_with_past_start,
  (SELECT count(*) FROM series WHERE span_days > 30)                AS spanning_over_30_days;

SELECT id, title, category, date, end_date,
       round(extract(epoch FROM (end_date - date)) / 86400) AS span_days
FROM public.events
WHERE end_date IS NOT NULL
  AND end_date > date + interval '14 days'
  AND coalesce(category, '') <> 'Festival'
  AND title !~* '\m(exhibit|exhibition|on view|installation|gallery|museum|festival|fest|fair|season|lights|holiday light|ice rink|skating)s?\M'
ORDER BY span_days DESC
LIMIT 40;

-- Rows the rule KEEPS despite a long span. Read these too: a keep that is
-- really a series means the word list needs a change before the repair.
SELECT id, title, category, date, end_date,
       round(extract(epoch FROM (end_date - date)) / 86400) AS span_days
FROM public.events
WHERE end_date IS NOT NULL
  AND end_date > date + interval '14 days'
  AND (coalesce(category, '') = 'Festival'
       OR title ~* '\m(exhibit|exhibition|on view|installation|gallery|museum|festival|fest|fair|season|lights|holiday light|ice rink|skating)s?\M')
ORDER BY span_days DESC
LIMIT 40;

-- REPAIR -------------------------------------------------------------------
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
--   AND end_date > date + interval '14 days'
--   AND coalesce(category, '') <> 'Festival'
--   AND title !~* '\m(exhibit|exhibition|on view|installation|gallery|museum|festival|fest|fair|season|lights|holiday light|ice rink|skating)s?\M';
--
-- UPDATE public.events e
-- SET end_date = NULL
-- FROM public._backup_web_be_079_end_dates b
-- WHERE b.id = e.id
--   AND e.end_date IS NOT NULL
--   AND e.end_date > e.date + interval '14 days';
--
-- -- Compare this count with rows_to_null from the preview, then:
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e SET end_date = b.end_date
--   FROM public._backup_web_be_079_end_dates b WHERE b.id = e.id;
