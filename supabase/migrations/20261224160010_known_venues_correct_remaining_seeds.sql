-- WEB-BE-083: the rest of the seeded known_venues pins, and seven addresses.
--
-- 20261222120010 and 20261223160010 corrected seventeen pins. These are the
-- other seeds. Upcoming events on each old pin, anon read 2026-12-22: Wells
-- Fargo Arena 37, Knapp Center 18, The Ingersoll 10, Art Center 6, Firetrucker
-- 2, and one each for Big Grove, Exile, Iowa Distilling, Jester Park, Scottish
-- Rite and Varsity Cinema. The rest have none today.
--
-- WHERE THE NUMBERS COME FROM. OpenStreetMap through Nominatim, queried
-- 2026-12-22, object id beside each row. (c) OpenStreetMap contributors, ODbL.
-- The first three equal the pins public.venues already holds. Five rows are
-- not the building itself, because OSM has no object for it:
--   * Iowa Distilling, Middlebrook and Skate South are Nominatim's estimate of
--     the house number along the cited road, so good to a block or so.
--   * The Biergarten is beside Lauridsen Amphitheater and takes its pin.
--   * The Farmers' Market fills several streets; it takes the district's pin.
-- OSM calls the arena Casey's Center. Renaming it is a separate decision, and
-- the alias is already on the row.
--
-- NOT CHANGED. MidAmerican Energy Stage is within 100 feet of OSM node
-- 5834599403. Iowa State Fair Grandstand was not found in OSM.
--
-- WHAT ELSE MOVES. The Art Center's real pin is west of the "Ingersoll" box
-- that /events filters by, so src/lib/eventAreas.ts widens in this release.
--
-- Additive in effect: a row changes only while it still holds the exact seed,
-- so an admin's correction wins and a replay is a no-op. Stored events keep the
-- old values until scripts/web-be-083-repair-event-coordinates.sql is run. No
-- schema change, so no NOTIFY.

UPDATE public.known_venues AS kv
SET latitude = v.lat, longitude = v.lng
FROM (VALUES
  ('Wells Fargo Arena',               41.5908, -93.6208, 41.5925082, -93.6210723),  -- way 54453053, 0.12 mi
  ('Knapp Center',                    41.6047, -93.6536, 41.6047781, -93.6522633),  -- way 676948709, 0.07 mi
  ('The Ingersoll',                   41.5847, -93.6683, 41.5866376, -93.6674153),  -- way 297961627, 0.14 mi
  ('Des Moines Art Center',           41.5847, -93.6686, 41.5839420, -93.6811866),  -- node 600667768, 0.65 mi
  ('Firetrucker Brewery',             41.7258, -93.6056, 41.7299333, -93.6098343),  -- way 37552649, 0.36 mi
  ('Big Grove Brewery',               41.5847, -93.6419, 41.5864433, -93.6392446),  -- node 9917283263, 0.18 mi
  ('Exile Brewing Company',           41.5856, -93.6322, 41.5830167, -93.6370216),  -- way 102680791, 0.31 mi
  ('Jester Park Nature Center',       41.7533, -93.81, 41.7827534, -93.7912393),  -- relation 17303279, 2.25 mi
  ('Scottish Rite Consistory',        41.5867, -93.6325, 41.5909128, -93.6252883),  -- way 106781223, 0.47 mi
  ('Varsity Cinema',                  41.5953, -93.6639, 41.6007718, -93.6505907),  -- way 1136584075, 0.78 mi
  ('Horizon Events Center',           41.6189, -93.7936, 41.6123893, -93.7586740),  -- way 67029343, 1.86 mi
  ('Lauridsen Amphitheater',          41.5589, -93.6456, 41.5713642, -93.6475067),  -- way 964783246, 0.87 mi
  ('Clive Public Library',            41.6189, -93.7897, 41.6092791, -93.7758319),  -- node 367084071, 0.98 mi
  ('West Des Moines Public Library',  41.5503, -93.7647, 41.5659923, -93.7591338),  -- way 320468719, 1.12 mi
  ('Confluence Brewing Company',      41.5622, -93.6125, 41.5683881, -93.6324033),  -- node 2807770608, 1.11 mi
  ('The Brenton Arboretum',           41.6847, -94.0153, 41.6622946, -93.9885848),  -- way 61956229, 2.07 mi
  ('Pappajohn Sculpture Park',        41.5867, -93.635, 41.5850834, -93.6354864),  -- way 1106728268, 0.11 mi
  ('Western Gateway Park',            41.5867, -93.6342, 41.5853150, -93.6351894),  -- way 53853508, 0.11 mi
  ('Anne and Bill Riley Stage',       41.5942, -93.55, 41.5946341, -93.5530285),  -- way 46980590, 0.16 mi
  ('Susan Knapp Amphitheater',        41.6633, -93.73, 41.5963725, -93.5496100),  -- way 46979188, 10.40 mi
  ('Paws & Pints',                    41.6097, -93.6667, 41.5564052, -93.7021814),  -- way 1317731254, 4.11 mi
  ('HiFi Brew Lounge',                41.5869, -93.6208, 41.5874142, -93.6137827),  -- way 849629356 (220 E 3rd St), 0.36 mi
  ('Downtown Farmers'' Market',       41.5869, -93.6194, 41.5850530, -93.6207083),  -- way 905598885 (Historic Court District), 0.14 mi
  ('Des Moines Biergarten',           41.5556, -93.6458, 41.5713642, -93.6475067),  -- way 964783246 (the amphitheater beside it), 1.09 mi
  ('Iowa Distilling Company',         41.4817, -93.7589, 41.4832666, -93.7619060),  -- way 16042403, house number interpolated, 0.19 mi
  ('Middlebrook Mercantile',          41.6558, -93.7619, 41.4833035, -93.7562566),  -- way 16042403, house number interpolated, 11.92 mi
  ('Skate South',                     41.5289, -93.6303, 41.5117649, -93.5980131)  -- way 16046796, house number interpolated, 2.05 mi
) AS v(name, old_lat, old_lng, lat, lng)
WHERE kv.name = v.name
  AND kv.latitude = v.old_lat
  AND kv.longitude = v.old_lng;

-- The scrapers copy the address onto an event too. 730 3rd St is the EMC Expo
-- Center (way 106780498) and 2601 Forest Ave is Drake's practice gym (way
-- 676948710). The other five are the wrong site, two of them in the wrong town.
UPDATE public.known_venues AS kv
SET address = v.address, city = v.city, zip = v.zip
FROM (VALUES
  ('Wells Fargo Arena',        '730 3rd St',               '233 Center St',           'Des Moines', '50309'),  -- way 54453053
  ('Knapp Center',             '2601 Forest Ave',          '2525 Forest Ave',         'Des Moines', '50311'),  -- way 676948709
  ('Paws & Pints',             '2815 Beaver Ave',          '6218 Willowmere Dr',      'Des Moines', '50321'),  -- way 1317731254
  ('Susan Knapp Amphitheater', '6075 NW 62nd Ave',         '3000 E Grand Ave',        'Des Moines', '50317'),  -- iowastatefairgrounds.org/buildings/outdoor-stages
  ('Des Moines Biergarten',    '100 Locust St',            '2201 George Flagg Pkwy',  'Des Moines', '50321'),  -- Greater Des Moines Partnership member list
  ('Skate South',              '6450 Fleur Dr',            '10494 County Line Rd',    'Des Moines', '50320'),  -- Greater Des Moines Partnership member list
  ('Middlebrook Mercantile',   '3005 SE Convenience Blvd', '4125 Cumming Ave',        'Cumming',    '50061')   -- traveliowa.com and cumming.iowa.gov
) AS v(name, old_address, address, city, zip)
WHERE kv.name = v.name
  AND kv.address = v.old_address;
