-- WEB-BE-083: give stored upcoming events their known venue's coordinates.
-- NOT RUN. Writes to production; needs the owner's approval (prd.json note).
--
-- OPTIONAL. The nightly data-quality-heal fills the missing coordinates by
-- itself once the release carrying WEB-BE-083 is deployed. This does it at
-- once, and also does two things the job does not: it moves upcoming events
-- off the four seed pins the migration corrected, and it fills venue_id.
--
-- Anon count 2026-12-22, before: 123 of 430 upcoming events without
-- coordinates. Expected after: 13 (city-only text, donor centers, kids'
-- soccer sites).
--
-- RUN IT ONLY AFTER 20261221050010 and 20261222120010 are applied.
--   1. Run the PREVIEW block and read it: the venue beside each string is the
--      pin those events get.
--   2. Run the REPAIR block in the same psql session. COMMIT only if its row
--      count is the sum of the preview's events column.
--   3. Re-run the last SELECT and put both counts in the WEB-BE-083 notes.
-- A re-run is a no-op, and the old values are kept in a backup table.

-- PREVIEW ------------------------------------------------------------------
CREATE TEMP TABLE event_pin_repair AS
WITH named AS (
  SELECT s.venue, public.find_matching_venue(s.venue) AS venue_id
  FROM (SELECT DISTINCT venue FROM public.events WHERE date >= now() AND venue IS NOT NULL) AS s
),
seed_pins(name, lat, lng) AS (VALUES
  ('Funny Bone Comedy Club', 41.5352, -93.8008),
  ('Blank Park Zoo',         41.5378, -93.6297),
  ('Temple Theater',         41.5847, -93.6269),
  ('Wooly''s',               41.5908, -93.6097)
)
SELECT e.id, e.venue, e.latitude AS old_lat, e.longitude AS old_lng, e.venue_id AS old_venue_id,
       kv.id AS venue_id, kv.name AS known_venue, kv.latitude, kv.longitude
FROM public.events e
JOIN named n ON n.venue = e.venue
JOIN public.known_venues kv ON kv.id = n.venue_id
LEFT JOIN seed_pins p ON p.name = kv.name
WHERE e.date >= now()
  AND kv.latitude IS NOT NULL AND kv.longitude IS NOT NULL
  AND (kv.latitude, kv.longitude) IS DISTINCT FROM (e.latitude, e.longitude)
  AND (e.latitude IS NULL OR e.longitude IS NULL
       OR (e.latitude::float8 = p.lat AND e.longitude::float8 = p.lng));

SELECT venue, known_venue, latitude, longitude, count(*) AS events,
       count(*) FILTER (WHERE old_lat IS NOT NULL) AS moved_off_a_seed_pin
FROM event_pin_repair GROUP BY 1, 2, 3, 4 ORDER BY events DESC;

-- REPAIR -------------------------------------------------------------------
-- BEGIN;
-- CREATE TABLE IF NOT EXISTS public._backup_web_be_083_event_pins AS
--   SELECT id, latitude, longitude, venue_id, now() AS backed_up_at FROM public.events WHERE false;
-- -- RLS with no policy keeps it service-role only.
-- ALTER TABLE public._backup_web_be_083_event_pins ENABLE ROW LEVEL SECURITY;
-- INSERT INTO public._backup_web_be_083_event_pins (id, latitude, longitude, venue_id, backed_up_at)
--   SELECT id, old_lat, old_lng, old_venue_id, now() FROM event_pin_repair;
-- UPDATE public.events e
--    SET latitude = r.latitude, longitude = r.longitude, venue_id = coalesce(e.venue_id, r.venue_id)
--   FROM event_pin_repair r WHERE r.id = e.id;
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e
--      SET latitude = b.latitude, longitude = b.longitude, venue_id = b.venue_id
--     FROM public._backup_web_be_083_event_pins b WHERE b.id = e.id;

-- COUNT (before and after) --------------------------------------------------
SELECT count(*) AS upcoming,
       count(*) FILTER (WHERE latitude IS NULL OR longitude IS NULL) AS without_coordinates
FROM public.events WHERE date >= now();
