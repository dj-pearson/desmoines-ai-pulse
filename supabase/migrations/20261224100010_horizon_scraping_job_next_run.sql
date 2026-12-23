-- WEB-BE-106: start the Horizon Events Center job, which was never due.
--
-- 20260729000001 inserted it without next_run. The column defaults to NULL, and
-- run_scraping_jobs() dispatches WHERE next_run <= NOW(), which NULL never
-- satisfies, so no cron run has picked it up. On 2026-12-22 production held no
-- event with a horizoneventscenter.com link, past or upcoming, while the
-- venue's own feed listed the West Des Moines Home Show for 2027-01-15.
--
-- ONLY THIS JOB. The six siblings seeded by that migration have the same gap,
-- but three belong to the hub (eventSourceProfiles.ownership) and the other
-- three do not read a free feed: due every 12 hours, they would start paid
-- renders and model calls nobody approved.
--
-- DAILY, NOT EVERY 12 HOURS: the venue lists a handful of shows, and a run that
-- finds none falls through to that same paid path. 06:00 UTC daily is one of
-- the schedules the dispatcher knows.
--
-- DUE IN TWO DAYS, because a release applies migrations before the merge that
-- deploys the functions, and the deployed adapter still stores this venue as
-- "Clive" (the feed's own name for it), which matches no known venue.
--
-- Idempotent: a job that has a next_run, or that an admin rescheduled, repointed
-- or switched off, is left alone.
UPDATE public.scraping_jobs
   SET next_run = NOW() + INTERVAL '2 days',
       config = jsonb_set(config, '{schedule}', '"0 6 * * *"'::jsonb)
 WHERE name = 'Horizon Events Center'
   AND next_run IS NULL
   AND config->>'schedule' = '0 */12 * * *'
   AND config->>'url' = 'https://www.horizoneventscenter.com/upcoming-events/'
   AND (config->>'isActive')::boolean IS TRUE;
