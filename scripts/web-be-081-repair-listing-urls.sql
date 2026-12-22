-- WEB-BE-081: repair events whose source_url is the Catch Des Moines listing.
-- NOT RUN. Writes to production; needs the owner's approval (prd.json note).
--
-- Counts from anon reads on 2026-12-22 (visible to anon; psql may see more):
--   328 rows on the live listing URL and 30 on a web.archive.org copy of it,
--   29 of the 358 upcoming.
--   186 move to their event's page (25 of the upcoming ones).
--   172 have no page that can be named and get an empty link (4 upcoming): the
--       listing is gone from the site, or two current pages share the title.
--
-- RUN IT ONLY AFTER the release that carries this commit has deployed
-- firecrawl-scraper and ingest-events. The old firecrawl-scraper wrote these
-- rows and adds about ten a day; its duplicate check also needs two equal
-- links, so against repaired rows it could insert a second copy.
--
-- Where the pages come from: the event URLs in catchdesmoines.com/sitemap.xml,
-- read 2026-12-22, whose slug spells the row's title and which no other URL in
-- the sitemap also spells. The pages themselves were not opened (the site
-- refused the request), so check a few by hand from the sample in step 1.
-- An empty link shows as no source button on the site and in both apps.
--
-- Independent of web-be-081-repair-source-urls.sql; run them in either order.
--
-- Run in psql against production:
--   1. Run the PREVIEW block. Record the counts and open a few new_url links.
--   2. Run the REPAIR block in the same session. COMMIT only if its row count
--      matches rows_to_repair.
--   3. Re-run the preview's count: rows_to_repair should be 0. Put both counts
--      in the WEB-BE-081 notes in prd.json.
-- A re-run is a no-op, and the old values are kept in a backup table.

-- PREVIEW ------------------------------------------------------------------
CREATE TEMP TABLE listing_event_page (title text PRIMARY KEY, url text NOT NULL);
INSERT INTO listing_event_page VALUES
  ('$5.55 Movie Ticket Wednesdays!',
   'https://www.catchdesmoines.com/event/%245-55-movie-ticket-wednesdays!/55264/'),
  ('1900 Farm Dinners',
   'https://www.catchdesmoines.com/event/1900-farm-dinners/58804/'),
  ('A Very Merry Big Grove',
   'https://www.catchdesmoines.com/event/a-very-merry-big-grove/60063/'),
  ('Angel Tree',
   'https://www.catchdesmoines.com/event/angel-tree/60172/'),
  ('Annie',
   'https://www.catchdesmoines.com/event/annie/56289/'),
  ('Artists on Fire: Todd Hido Exhibit',
   'https://www.catchdesmoines.com/event/artists-on-fire%3a-todd-hido-exhibit/59770/'),
  ('AudaTours Des Moines Audio Tour: Landmarks, Laws & Legends Unveiled',
   'https://www.catchdesmoines.com/event/audatours-des-moines-audio-tour%3a-landmarks-laws-%26-legends-unveiled/55749/'),
  ('Christmas at Noce!',
   'https://www.catchdesmoines.com/event/christmas-at-noce!/59590/'),
  ('College Hoops @ Casey''s Center: Iowa Hawkeyes vs. Alabama Crimson',
   'https://www.catchdesmoines.com/event/college-hoops-%40-caseys-center%3a-iowa-hawkeyes-vs-alabama-crimson/58342/'),
  ('Countdown to 2027',
   'https://www.catchdesmoines.com/event/countdown-to-2027/60341/'),
  ('Dahl Historic Dinners at Tangen',
   'https://www.catchdesmoines.com/event/dahl-historic-dinners-at-tangen/58806/'),
  ('Daily Lunch Special',
   'https://www.catchdesmoines.com/event/daily-lunch-special/55640/'),
  ('Exhibition: "Let Us Gather in a Flourishing Way" / Contemporary Latinx Painting',
   'https://www.catchdesmoines.com/event/exhibition%3a-let-us-gather-in-a-flourishing-way-contemporary-latinx-painting/59313/'),
  ('FLIXMAS at Flix Brewhouse: Holiday Movies, Festive Prizes & More',
   'https://www.catchdesmoines.com/event/flixmas-at-flix-brewhouse%3a-holiday-movies-festive-prizes-%26-more/60141/'),
  ('Festival of Trees & Lights',
   'https://www.catchdesmoines.com/event/festival-of-trees-and-lights/20995/'),
  ('Gilroy''s Igloo Experiences',
   'https://www.catchdesmoines.com/event/gilroys-igloo-experiences/60215/'),
  ('Hello 2027: New Year''s Eve at Rudolph''s Rooftop',
   'https://www.catchdesmoines.com/event/hello-2027%3a-new-year%e2%80%99s-eve-at-rudolph%e2%80%99s-rooftop/60036/'),
  ('Holiday Paint Classes & Festive DIY Sessions',
   'https://www.catchdesmoines.com/event/holiday-paint-classes-%26-festive-diy-sessions/60415/'),
  ('Holiday Patio Pop-Up at Spare Time Des Moines!',
   'https://www.catchdesmoines.com/event/holiday-patio-pop-up-at-spare-time-des-moines!/60201/'),
  ('Holiday Pop Up at Rock River Grill',
   'https://www.catchdesmoines.com/event/holiday-pop-up-at-rock-river-grill/59049/'),
  ('Holiday Streakers 2026',
   'https://www.catchdesmoines.com/event/holiday-streakers-2026/59814/'),
  ('Jolly Holiday Lights',
   'https://www.catchdesmoines.com/event/jolly-holiday-lights/60114/'),
  ('Kramp-ish Christmas',
   'https://www.catchdesmoines.com/event/kramp-ish-christmas/60070/'),
  ('LifeServe''s Good Deeds / Great Brews',
   'https://www.catchdesmoines.com/event/lifeserves-good-deeds-great-brews/60348/'),
  ('Merry Month of Firetrucker',
   'https://www.catchdesmoines.com/event/merry-month-of-firetrucker/60335/'),
  ('National Blood Donor Month with LifeServe',
   'https://www.catchdesmoines.com/event/national-blood-donor-month-with-lifeserve/60345/'),
  ('Rudolph''s Rooftop at Republic On Grand',
   'https://www.catchdesmoines.com/event/rudolphs-rooftop-at-republic-on-grand/59928/'),
  ('SnowGlobe 2026',
   'https://www.catchdesmoines.com/event/snowglobe-2026/59951/'),
  ('Tinsel at Either / Or',
   'https://www.catchdesmoines.com/event/tinsel-at-either-or/59696/');

-- The base URL may carry any filter, and may be wrapped in an archive copy.
CREATE TEMP VIEW listing_url_repair AS
SELECT e.id, e.title, e.venue, e.date, e.source_url AS old_url, coalesce(p.url, '') AS new_url
FROM public.events e
LEFT JOIN listing_event_page p ON p.title = e.title
WHERE e.source_url ~* '^(https?://web\.archive\.org/web/[0-9]+[a-z_]*/)?https?://(www\.)?catchdesmoines\.com/events/?([?#].*)?$';

SELECT count(*)                                               AS rows_to_repair,
       count(*) FILTER (WHERE new_url <> '')                  AS moved_to_event_page,
       count(*) FILTER (WHERE new_url = '')                   AS left_without_a_link,
       count(*) FILTER (WHERE new_url = '' AND date >= now()) AS upcoming_left_without_a_link
FROM listing_url_repair;

SELECT date, title, venue, new_url FROM listing_url_repair ORDER BY date DESC LIMIT 40;

-- REPAIR -------------------------------------------------------------------
-- -- Needs listing_url_repair from PREVIEW, in the same psql session.
-- BEGIN;
--
-- CREATE TABLE IF NOT EXISTS public._backup_web_be_081_listing_urls AS
--   SELECT id, source_url, now() AS backed_up_at FROM public.events WHERE false;
-- -- public tables are reachable through PostgREST; RLS with no policy keeps
-- -- this one service-role only, as the rls-config audit expects.
-- ALTER TABLE public._backup_web_be_081_listing_urls ENABLE ROW LEVEL SECURITY;
--
-- INSERT INTO public._backup_web_be_081_listing_urls (id, source_url, backed_up_at)
-- SELECT id, old_url, now() FROM listing_url_repair;
--
-- UPDATE public.events e
-- SET source_url = r.new_url
-- FROM listing_url_repair r
-- WHERE r.id = e.id;
--
-- -- Compare this count with rows_to_repair from the preview, then:
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e SET source_url = b.source_url
--   FROM public._backup_web_be_081_listing_urls b WHERE b.id = e.id;
