-- WEB-BE-083: give stored upcoming events their known venue's coordinates.
-- NOT RUN. Writes to production; needs the owner's approval (prd.json note).
--
-- The nightly data-quality-heal fills missing coordinates by itself once the
-- release carrying WEB-BE-083 is deployed. It never touches a value that is
-- already there, so this script does what it cannot: it moves upcoming events
-- off the 44 seed pins the migrations corrected, replaces the two seeded street
-- addresses that belong to another building, and fills venue_id.
--
-- Anon count 2026-12-22, before: 123 of 430 upcoming events without
-- coordinates. Expected after: 13 (city-only text, donor centers, kids'
-- soccer sites). About 280 events also leave a wrong seed pin: Wooly's 45, Hoyt
-- Sherman 37, Civic Center 31, Vibrant 28, Val Air 27, Funny Bone 16, xBk 13,
-- Prairie Meadows 2, one each for Temple Theater, Living History Farms and the
-- Playhouse; then Wells Fargo Arena 37, Knapp Center 18, The Ingersoll 10, Art
-- Center 6, Firetrucker 2, and one each for Big Grove, Exile, Iowa Distilling,
-- Jester Park, Scottish Rite and Varsity Cinema. About 50 also carry a wrong
-- street address (Wells Fargo Arena 35, Knapp Center 18).
--
-- RUN IT ONLY AFTER 20261221050010, 20261222120010, 20261223160010 and
-- 20261224160010 are applied.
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
  ('Wooly''s',               41.5908, -93.6097),
  -- corrected by 20261223160010
  ('Vibrant Music Hall',                  41.5917, -93.8869),
  ('Hoyt Sherman Place',                  41.5847, -93.6433),
  ('Civic Center of Greater Des Moines',  41.5869, -93.6285),
  ('Val Air Ballroom',                    41.5722, -93.7494),
  ('Iowa State Fairgrounds',              41.5928, -93.5658),
  ('Principal Park',                      41.5811, -93.6233),
  ('Science Center of Iowa',              41.5856, -93.6308),
  ('Greater Des Moines Botanical Garden', 41.5917, -93.6156),
  ('Prairie Meadows Casino & Hotel',      41.6453, -93.4767),
  ('Water Works Park',                    41.5589, -93.6456),
  ('Des Moines Community Playhouse',      41.5856, -93.6683),
  ('xBk Live',                            41.5939, -93.6631),
  ('Living History Farms',                41.6494, -93.8069),
  -- corrected by 20261224160010
  ('Wells Fargo Arena',                     41.5908, -93.6208),
  ('Knapp Center',                          41.6047, -93.6536),
  ('The Ingersoll',                         41.5847, -93.6683),
  ('Des Moines Art Center',                 41.5847, -93.6686),
  ('Firetrucker Brewery',                   41.7258, -93.6056),
  ('Big Grove Brewery',                     41.5847, -93.6419),
  ('Exile Brewing Company',                 41.5856, -93.6322),
  ('Jester Park Nature Center',             41.7533, -93.81),
  ('Scottish Rite Consistory',              41.5867, -93.6325),
  ('Varsity Cinema',                        41.5953, -93.6639),
  ('Horizon Events Center',                 41.6189, -93.7936),
  ('Lauridsen Amphitheater',                41.5589, -93.6456),
  ('Clive Public Library',                  41.6189, -93.7897),
  ('West Des Moines Public Library',        41.5503, -93.7647),
  ('Confluence Brewing Company',            41.5622, -93.6125),
  ('The Brenton Arboretum',                 41.6847, -94.0153),
  ('Pappajohn Sculpture Park',              41.5867, -93.635),
  ('Western Gateway Park',                  41.5867, -93.6342),
  ('Anne and Bill Riley Stage',             41.5942, -93.55),
  ('Susan Knapp Amphitheater',              41.6633, -93.73),
  ('Paws & Pints',                          41.6097, -93.6667),
  ('HiFi Brew Lounge',                      41.5869, -93.6208),
  ('Downtown Farmers'' Market',             41.5869, -93.6194),
  ('Des Moines Biergarten',                 41.5556, -93.6458),
  ('Iowa Distilling Company',               41.4817, -93.7589),
  ('Middlebrook Mercantile',                41.6558, -93.7619),
  ('Skate South',                           41.5289, -93.6303)
),
-- As the scrapers wrote it: address, city, state, zip.
seed_locations(name, location) AS (VALUES
  ('Wells Fargo Arena', '730 3rd St, Des Moines, IA, 50309'),
  ('Knapp Center',      '2601 Forest Ave, Des Moines, IA, 50311')
),
checked AS (
  SELECT e.id, e.venue, e.latitude AS old_lat, e.longitude AS old_lng, e.venue_id AS old_venue_id,
         e.location AS old_location, kv.id AS venue_id, kv.name AS known_venue,
         kv.latitude AS kv_lat, kv.longitude AS kv_lng,
         concat_ws(', ', kv.address, kv.city, kv.state, kv.zip) AS kv_location,
         (kv.latitude, kv.longitude) IS DISTINCT FROM (e.latitude, e.longitude)
           AND (e.latitude IS NULL OR e.longitude IS NULL
                OR (e.latitude::float8 = p.lat AND e.longitude::float8 = p.lng)) IS TRUE AS move_pin,
         (e.location = l.location) IS TRUE
           AND e.location <> concat_ws(', ', kv.address, kv.city, kv.state, kv.zip) AS fix_location
  FROM public.events e
  JOIN named n ON n.venue = e.venue
  JOIN public.known_venues kv ON kv.id = n.venue_id
  LEFT JOIN seed_pins p ON p.name = kv.name
  LEFT JOIN seed_locations l ON l.name = kv.name
  WHERE e.date >= now()
    AND kv.latitude IS NOT NULL AND kv.longitude IS NOT NULL
)
SELECT id, venue, old_lat, old_lng, old_venue_id, old_location, venue_id, known_venue,
       CASE WHEN move_pin THEN kv_lat ELSE old_lat END AS latitude,
       CASE WHEN move_pin THEN kv_lng ELSE old_lng END AS longitude,
       CASE WHEN fix_location THEN kv_location ELSE old_location END AS location,
       move_pin, fix_location
FROM checked
WHERE move_pin OR fix_location;

SELECT venue, known_venue, latitude, longitude, count(*) AS events,
       count(*) FILTER (WHERE move_pin AND old_lat IS NOT NULL) AS moved_off_a_seed_pin,
       count(*) FILTER (WHERE fix_location) AS new_address
FROM event_pin_repair GROUP BY 1, 2, 3, 4 ORDER BY events DESC;

-- REPAIR -------------------------------------------------------------------
-- BEGIN;
-- CREATE TABLE IF NOT EXISTS public._backup_web_be_083_event_pins AS
--   SELECT id, latitude, longitude, venue_id, location, now() AS backed_up_at FROM public.events WHERE false;
-- -- RLS with no policy keeps it service-role only.
-- ALTER TABLE public._backup_web_be_083_event_pins ENABLE ROW LEVEL SECURITY;
-- INSERT INTO public._backup_web_be_083_event_pins (id, latitude, longitude, venue_id, location, backed_up_at)
--   SELECT id, old_lat, old_lng, old_venue_id, old_location, now() FROM event_pin_repair;
-- UPDATE public.events e
--    SET latitude = r.latitude, longitude = r.longitude, location = r.location,
--        venue_id = coalesce(e.venue_id, r.venue_id)
--   FROM event_pin_repair r WHERE r.id = e.id;
-- COMMIT;   -- or ROLLBACK;
--
-- To reverse:
--   UPDATE public.events e
--      SET latitude = b.latitude, longitude = b.longitude, venue_id = b.venue_id, location = b.location
--     FROM public._backup_web_be_083_event_pins b WHERE b.id = e.id;

-- COUNT (before and after) --------------------------------------------------
SELECT count(*) AS upcoming,
       count(*) FILTER (WHERE latitude IS NULL OR longitude IS NULL) AS without_coordinates
FROM public.events WHERE date >= now();
