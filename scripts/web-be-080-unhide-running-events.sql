-- WEB-BE-080: bring back events hidden while still running.
-- NOT RUN. Writes to production; needs the owner's approval.
--
-- The 30-day hide compared the start date until migration 20261222140010, so a
-- running exhibit went dark a month after it opened.
--
-- ONE ROW PER EVENT, not every hidden row. Until 2026-12-19 the crawler stored
-- a running event once per day (WEB-BE-082), so the hidden rows are mostly
-- copies: 42 of "Daily Lunch Special", 44 of one audio tour. This un-hides the
-- earliest-starting hidden row of each title + venue (the same keeper
-- web-be-082-merge-running-event-copies.sql picks), and only when no copy of
-- the event is visible and still running. A placeholder venue ("Des Moines,
-- IA", "See website") matches any venue for that check.
--
-- Left alone: series ends (event_effective_end returns the start, so a 2028
-- trivia night never qualifies), merged and archived rows, a row a submitter or
-- moderator took down (submission_id set, or hidden within 30 days of starting,
-- which the job never did), and an event whose run is over.
--
-- hidden_at is CLEARED. unhide_stale_event leaves it set to make a restore
-- stick, but the sitemaps skip any row with hidden_at, and the job would never
-- hide the event again after it closes.
--
-- MEASURED 2026-12-22: the 4,879 events anon can read, loaded into PGlite and
-- put through this preview. hidden_with_future_end_date 352,
-- hidden_and_still_running 193 (the other 159 are series ends),
-- rows_to_unhide 1. The other running events each still have a visible copy.
-- The 1 is "Young Talent Night at the Nipper", a repeating night whose text
-- never says weekly: skip it. So there is nothing worth restoring TODAY. That
-- changes if the migration waits: the crawler stopped adding daily copies on
-- 2026-12-19, so from about 2027-01-19 the old rule hides the last visible row
-- of exhibits that run to 2027-01-24. Re-measure after applying.
--
-- Run in psql against production, AFTER 20261222140010 is applied (it uses
-- event_effective_end; without the migration the nightly job re-hides these):
--   1. PREVIEW. Record rows_to_unhide in the WEB-BE-080 notes; read the rows.
--   2. Drop any row you do not want (add AND id NOT IN (...) to the REPAIR
--      INSERT). Uncomment and run REPAIR; COMMIT only if its count equals the preview
--      less the rows you dropped.
--   3. PREVIEW again: rows_to_unhide should be 0. A re-run is a no-op.

-- PREVIEW ------------------------------------------------------------------
CREATE OR REPLACE TEMP VIEW web_be_080_candidates AS
WITH running AS (
  SELECT id, title, venue, category, date, end_date, is_hidden, hidden_at, submission_id,
         lower(btrim(title)) AS t,
         CASE WHEN lower(btrim(coalesce(venue, ''))) IN ('des moines, ia', 'des moines', 'see website', 'not specified')
              THEN '' ELSE lower(btrim(coalesce(venue, ''))) END AS v
  FROM public.events
  WHERE NOT coalesce(is_merged, false)
    AND archived_at IS NULL
    AND end_date - date > interval '12 hours'
    AND public.event_effective_end(date, end_date, title, category, original_description) > now()
)
SELECT DISTINCT ON (h.t, h.v) h.id, h.title, h.venue, h.category, h.date, h.end_date, h.hidden_at
FROM running h
WHERE h.is_hidden
  AND h.submission_id IS NULL
  AND h.hidden_at >= h.date + interval '30 days'
  AND NOT EXISTS (
    SELECT 1 FROM running s
    WHERE NOT s.is_hidden AND s.t = h.t AND s.date <= now()
      AND (s.v = h.v OR s.v = '' OR h.v = '')
  )
ORDER BY h.t, h.v, h.date, h.id;

SELECT
  (SELECT count(*) FROM web_be_080_candidates) AS rows_to_unhide,
  (SELECT count(*) FROM public.events
    WHERE is_hidden
      AND public.event_effective_end(date, end_date, title, category, original_description) > now())
    AS hidden_and_still_running,
  (SELECT count(*) FROM public.events WHERE is_hidden AND end_date > now()) AS hidden_with_future_end_date;

SELECT * FROM web_be_080_candidates ORDER BY end_date, title;

-- REPAIR -------------------------------------------------------------------
-- -- Same psql session as PREVIEW.
-- BEGIN;
--
-- CREATE TABLE IF NOT EXISTS public._backup_web_be_080_unhidden (
--   id uuid PRIMARY KEY, hidden_at timestamptz, backed_up_at timestamptz DEFAULT now()
-- );
-- -- RLS with no policy keeps it service-role only.
-- ALTER TABLE public._backup_web_be_080_unhidden ENABLE ROW LEVEL SECURITY;
--
-- WITH kept AS (
--   INSERT INTO public._backup_web_be_080_unhidden (id, hidden_at)
--   SELECT id, hidden_at FROM web_be_080_candidates WHERE true
--   ON CONFLICT (id) DO UPDATE SET hidden_at = excluded.hidden_at, backed_up_at = now()
--   RETURNING id
-- )
-- UPDATE public.events e
-- SET is_hidden = false, hidden_at = NULL
-- FROM kept WHERE kept.id = e.id;
--
-- -- Compare the UPDATE count with rows_to_unhide, then:
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e SET is_hidden = true, hidden_at = b.hidden_at
--   FROM public._backup_web_be_080_unhidden b WHERE b.id = e.id;
