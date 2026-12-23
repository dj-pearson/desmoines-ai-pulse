-- WEB-BE-081: repair events whose source_url is a cookie vendor or an archive copy.
-- NOT RUN. Writes to production; needs the owner's approval (prd.json note).
--
-- Counts from anon reads on 2026-12-21 (visible to anon; psql may see more):
--   157 rows on cookieyes.com, 6 of them upcoming
--    67 rows on web.archive.org, 3 upcoming (29 wrap an event page, 30 the
--       listing, 8 another site)
--   328 rows on the live listing URL, 26 upcoming; left alone, see below
--
-- RUN IT ONLY AFTER the release that carries WEB-BE-081 has deployed
-- extract-catchdesmoines-urls. That function wrote the cookieyes rows, and the
-- old version would write them again over the URLs restored here.
--
-- What it does:
--   * a cookie vendor's URL becomes the event's Catch Des Moines page where it
--     is known (source_detail_url, or the map below, read from the log of
--     crawler run 50291764692) and an empty string where it is not. The
--     original was overwritten and nothing else holds it. The site and both
--     apps show no source button for an empty string, which beats a link to a
--     cookie vendor.
--   * an archive.org copy becomes the URL it is a copy of.
--   * listing URLs are not touched. No row on one has a source_detail_url to
--     move to, and eventDedup.ts matches on an equal source_url, so blanking
--     them while ai-crawler still stores the listing URL could add duplicates.
--
-- Run in psql against production:
--   1. Run the PREVIEW block. Record the counts and read the sample.
--   2. Run the REPAIR block in the same session. COMMIT only if its row count
--      matches rows_to_repair.
--   3. Re-run the preview: rows_to_repair should be 0. Put both counts in the
--      WEB-BE-081 notes in prd.json.
-- A re-run is a no-op, and the old values are kept in a backup table.

-- PREVIEW ------------------------------------------------------------------
CREATE TEMP TABLE known_detail (id uuid PRIMARY KEY, url text NOT NULL);
INSERT INTO known_detail VALUES
  ('4553d773-9388-4d09-9f51-7fd7e812cc87', 'https://www.catchdesmoines.com/event/good-times-comedy-open-mic/59815/'),
  ('1bb8b911-cb23-4186-a7da-dbaa87e2ff7e', 'https://www.catchdesmoines.com/event/the-never-before-scene-comedy-improv-show/57483/'),
  ('1f04d205-baa4-4338-833a-33a915f92882', 'https://www.catchdesmoines.com/event/the-ridgemont-comedy-open-mic/58578/'),
  ('ea33e963-1cd3-41cc-8337-5856f7b0b7b8', 'https://www.catchdesmoines.com/event/pop-n-jolly/60037/'),
  ('15487299-0b73-4540-bebe-66282c097672', 'https://www.catchdesmoines.com/event/trivia-night-at-the-royal-mile-every-thursday!/55174/'),
  ('293896c4-16e8-413d-825f-00c0897e8d30', 'https://www.catchdesmoines.com/event/very-merry-interactive-story-time-at-big-grove/60062/');

CREATE TEMP VIEW source_url_repair AS
SELECT e.id, e.title, e.date, e.source_url AS old_url,
       CASE
         WHEN e.source_url ~* '^https?://([^/]+\.)?(cdn-)?cookieyes\.com(/|$)'
           THEN coalesce(e.source_detail_url, k.url, '')
         ELSE regexp_replace(e.source_url, '^https?://web\.archive\.org/web/[0-9]+[a-z_]*/', '', 'i')
       END AS new_url
FROM public.events e
LEFT JOIN known_detail k ON k.id = e.id
WHERE e.source_url ~* '^https?://([^/]+\.)?(cdn-)?cookieyes\.com(/|$)'
   OR e.source_url ~* '^https?://web\.archive\.org/web/[0-9]+[a-z_]*/https?://';

SELECT count(*)                                              AS rows_to_repair,
       count(*) FILTER (WHERE old_url ILIKE '%cookieyes%')   AS cookie_vendor,
       count(*) FILTER (WHERE old_url ILIKE '%web.archive%') AS archive_copies,
       count(*) FILTER (WHERE new_url = '')                  AS left_without_a_link,
       count(*) FILTER (WHERE new_url = '' AND date >= now()) AS upcoming_left_without_a_link
FROM source_url_repair;

SELECT date, title, old_url, new_url FROM source_url_repair ORDER BY date DESC LIMIT 40;

-- REPAIR -------------------------------------------------------------------
-- -- Needs source_url_repair from PREVIEW, in the same psql session.
-- BEGIN;
--
-- CREATE TABLE IF NOT EXISTS public._backup_web_be_081_source_urls AS
--   SELECT id, source_url, now() AS backed_up_at FROM public.events WHERE false;
-- -- public tables are reachable through PostgREST; RLS with no policy keeps
-- -- this one service-role only, as the rls-config audit expects.
-- ALTER TABLE public._backup_web_be_081_source_urls ENABLE ROW LEVEL SECURITY;
--
-- INSERT INTO public._backup_web_be_081_source_urls (id, source_url, backed_up_at)
-- SELECT id, old_url, now() FROM source_url_repair;
--
-- UPDATE public.events e
-- SET source_url = r.new_url
-- FROM source_url_repair r
-- WHERE r.id = e.id;
--
-- -- Compare this count with rows_to_repair from the preview, then:
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e SET source_url = b.source_url
--   FROM public._backup_web_be_081_source_urls b WHERE b.id = e.id;
