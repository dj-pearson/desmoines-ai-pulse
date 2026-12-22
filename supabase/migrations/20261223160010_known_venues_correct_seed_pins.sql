-- WEB-BE-083: thirteen seeded known_venues pins that are 0.35 to 2.4 miles from
-- the building.
--
-- Every scraper copies this pin onto the events it matches, so a wrong one puts
-- a whole venue's calendar in the wrong place on the map and in near-me
-- distances. Upcoming events on each old pin, anon read 2026-12-22: Hoyt
-- Sherman 37, Civic Center 31, Vibrant 28, Val Air 27, xBk 13, Prairie Meadows
-- 2, Living History Farms 1, the Playhouse 1; none at the other five, which
-- are seasonal or about to be crawled (WEB-BE-106).
--
-- WHERE THE NUMBERS COME FROM. OpenStreetMap through Nominatim, queried
-- 2026-12-22, object id beside each row. (c) OpenStreetMap contributors, ODbL.
-- All thirteen equal the pin public.venues already has for the same place
-- (20261018000045), checked by anon read the same day.
--
-- WHAT ELSE MOVES. Two /events area filters are boxes over these pins, so
-- src/lib/eventAreas.ts changes in the same release: without it Principal Park
-- would leave Downtown and the Botanical Garden would leave East Village.
--
-- Additive in effect: each row changes only while it still holds the exact
-- seed, so an admin's correction wins and a replay is a no-op. Stored events
-- keep the old pin until scripts/web-be-083-repair-event-coordinates.sql is
-- run; the nightly heal only fills nulls. No schema change, so no NOTIFY.

UPDATE public.known_venues AS kv
SET latitude = v.lat, longitude = v.lng
FROM (VALUES
  ('Val Air Ballroom',                    41.5722, -93.7494, 41.5853367, -93.7064721),  -- way 67120132, 2.40 mi
  ('Living History Farms',                41.6494, -93.8069, 41.6233320, -93.7849694),  -- relation 1490383, 2.13 mi
  ('Vibrant Music Hall',                  41.5917, -93.8869, 41.5803102, -93.8567176),  -- way 1224497279, 1.75 mi
  ('Water Works Park',                    41.5589, -93.6456, 41.5689149, -93.6607467),  -- way 67058964, 1.04 mi
  ('Iowa State Fairgrounds',              41.5928, -93.5658, 41.5954105, -93.5464497),  -- relation 11821954, 1.02 mi
  ('Prairie Meadows Casino & Hotel',      41.6453, -93.4767, 41.6550811, -93.4896999),  -- way 47010542, 0.95 mi
  ('xBk Live',                            41.5939, -93.6631, 41.5997929, -93.6492950),  -- way 966324402 (1159 24th St), 0.82 mi
  ('Des Moines Community Playhouse',      41.5856, -93.6683, 41.5927717, -93.6738760),  -- way 132924310, 0.57 mi
  ('Science Center of Iowa',              41.5856, -93.6308, 41.5827401, -93.6208481),  -- way 46108595, 0.55 mi
  ('Civic Center of Greater Des Moines',  41.5869, -93.6285, 41.5871908, -93.6204880),  -- way 37355818, 0.41 mi
  ('Hoyt Sherman Place',                  41.5847, -93.6433, 41.5889555, -93.6381497),  -- way 104350388, 0.40 mi
  ('Greater Des Moines Botanical Garden', 41.5917, -93.6156, 41.5967526, -93.6139687),  -- way 34105517, 0.36 mi
  ('Principal Park',                      41.5811, -93.6233, 41.5802173, -93.6166144)   -- relation 1476861, 0.35 mi
) AS v(name, old_lat, old_lng, lat, lng)
WHERE kv.name = v.name
  AND kv.latitude = v.old_lat
  AND kv.longitude = v.old_lng;
