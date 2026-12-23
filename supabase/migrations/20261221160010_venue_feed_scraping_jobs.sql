-- WEB-BE-106: scrape three venue calendars nobody was reading.
--
-- Each publishes a public "The Events Calendar" REST feed, read by
-- _shared/domain-adapters/tribeEvents.ts through a profile in
-- _shared/eventSourceProfiles.ts. One plain request or a few per run, no
-- render and no model call. Ranking and robots.txt findings:
-- docs/scraping/VENUE_FEED_RANKING.md.
--
-- next_run IS SET, because run_scraping_jobs() dispatches WHERE next_run <=
-- NOW(), and NULL is never that: a row inserted without it is never scraped.
--
-- IT IS SET TWO DAYS OUT, because a release applies migrations before the merge
-- that deploys the functions. Until those deploy the scraper has no profile for
-- these hosts and would send each page through Browserless and the model.
--
-- 06:00 UTC daily is one of the schedules the dispatcher knows.
-- Additive and idempotent: an existing job of the same name is left alone.
INSERT INTO public.scraping_jobs (id, name, job_type, status, config, next_run)
SELECT gen_random_uuid(), v.name, 'event_scraper', 'idle',
       jsonb_build_object('url', v.url, 'schedule', '0 6 * * *', 'isActive', true),
       NOW() + INTERVAL '2 days'
FROM (VALUES
  ('Greater Des Moines Botanical Garden', 'https://dmbotanicalgarden.com/events/'),
  ('Des Moines Art Center', 'https://desmoinesartcenter.org/calendar/'),
  ('Living History Farms', 'https://www.lhf.org/events/')
) AS v(name, url)
WHERE NOT EXISTS (
  SELECT 1 FROM public.scraping_jobs sj WHERE sj.name = v.name
);
