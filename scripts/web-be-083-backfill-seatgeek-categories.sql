-- WEB-BE-083: give stored SeatGeek events the category their URL names.
-- NOT RUN. Writes to production; needs the owner's approval (prd.json note).
--
-- The adapter stored every type it had no exact name for as Entertainment, and
-- a re-scrape never changes a stored category, so the fixed adapter only helps
-- new events. Anon counts 2026-12-22, all Entertainment, all SeatGeek:
--   162 rows, 58 upcoming: Sports 135 (51), Arts 18 (3), Music 9 (4)
-- Rows whose URL says only "entertainment" stay as they are. So does any row
-- that is not Entertainment now, which keeps every category an admin set to
-- something else. An admin who chose Entertainment on purpose cannot be told
-- apart; read the preview for those.
--
-- RUN IT AFTER the release that carries WEB-BE-083 deploys firecrawl-scraper,
-- or events scraped in between need a second run. In psql:
--   1. Run the PREVIEW block and read it.
--   2. Run the REPAIR block in the same session. COMMIT only if its row count
--      is the sum of the preview's events column.
-- A re-run is a no-op, and the old values are kept in a backup table.
--
-- The words are those of TYPE_WORDS in
-- supabase/functions/_shared/domain-adapters/seatgeek.ts, in the same order;
-- seatgeek-category.test.ts fails if the two give different answers.

-- PREVIEW ------------------------------------------------------------------
CREATE TEMP TABLE seatgeek_category_repair AS
WITH parts AS (
  SELECT id, title, date, category AS old_category,
         lower(split_part(split_part(source_url, '?', 1), '/', 5)) AS first,
         lower(split_part(split_part(source_url, '?', 1), '/', 6)) AS second
  FROM public.events
  WHERE source_url ~* '^https?://(www\.)?seatgeek\.com/'
    AND category = 'Entertainment'
), typed AS (
  SELECT *, CASE WHEN second ~ '^\d{4}-\d{2}-\d{2}(-|$)' THEN first ELSE second END AS sg_type
  FROM parts
), mapped AS (
  SELECT *, regexp_split_to_array(sg_type, '[^a-z]+') AS words FROM typed
), decided AS (
  SELECT id, title, date, old_category, sg_type,
         CASE
           WHEN words && ARRAY['sport', 'sports', 'ncaa', 'mlb', 'nba', 'nfl', 'nhl', 'mls', 'wwe', 'nascar',
                               'baseball', 'basketball', 'football', 'hockey', 'soccer', 'volleyball', 'wrestling',
                               'rodeo', 'racing', 'auto'] THEN 'Sports'
           WHEN words && ARRAY['concert', 'music', 'classical', 'orchestral', 'vocal'] THEN 'Music'
           WHEN words && ARRAY['theater', 'broadway', 'dance', 'cirque'] THEN 'Arts'
           WHEN words && ARRAY['comedy'] THEN 'Comedy'
           WHEN words && ARRAY['family'] THEN 'Family'
         END AS category
  FROM mapped
)
SELECT * FROM decided WHERE category IS NOT NULL;

SELECT category, sg_type, count(*) AS events, count(*) FILTER (WHERE date >= now()) AS upcoming, min(title) AS example
FROM seatgeek_category_repair GROUP BY 1, 2 ORDER BY 1, 3 DESC;

-- REPAIR -------------------------------------------------------------------
-- BEGIN;
-- CREATE TABLE IF NOT EXISTS public._backup_web_be_083_seatgeek_categories AS
--   SELECT id, category, now() AS backed_up_at FROM public.events WHERE false;
-- -- RLS with no policy keeps it service-role only.
-- ALTER TABLE public._backup_web_be_083_seatgeek_categories ENABLE ROW LEVEL SECURITY;
-- INSERT INTO public._backup_web_be_083_seatgeek_categories (id, category, backed_up_at)
--   SELECT id, old_category, now() FROM seatgeek_category_repair;
-- UPDATE public.events e SET category = r.category
--   FROM seatgeek_category_repair r WHERE r.id = e.id AND e.category = r.old_category;
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e SET category = b.category
--     FROM public._backup_web_be_083_seatgeek_categories b WHERE b.id = e.id;
