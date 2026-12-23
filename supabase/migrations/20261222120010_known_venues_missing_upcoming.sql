-- WEB-BE-083: known_venues rows for the venues whose upcoming events have no
-- coordinates.
--
-- Measured with anon reads 2026-12-22: 123 of 430 upcoming events had none.
-- Hilton Coliseum 25, the RecPlex 15, Stoner Theater 6 and Stephens Auditorium
-- 5 had no row at all. Funny Bone 26, Wooly's 11 and Temple Theater 1 are
-- alias misses, fixed in 20261221050010.
--
-- WHERE THE NUMBERS COME FROM. OpenStreetMap through Nominatim, queried
-- 2026-12-22; the object id is beside each row. (c) OpenStreetMap
-- contributors, ODbL. Hilton, RecPlex, Stephens and Flix are the same objects
-- 20261018000045 used for public.venues. Stoner Theater is a room inside the
-- Civic Center building, so it takes that building's pin. OSM spells Noce
-- "Nove Jazz & Cabaret"; the house number is the one Noce publishes.
--
-- NO NEW PUBLIC PAGE. /music/venues and its sitemap read public.venues, not
-- this table. The link at the bottom only fills known_venue_id on rows that
-- already have a page.
--
-- No bare "RecPlex" alias: matchKnownVenue accepts a partial on an alias, and
-- another town's RecPlex would take this pin.
--
-- Additive: new rows, plus a pin correction that only touches a value still
-- equal to the seed. A replay is a no-op. Stored events are filled by
-- data-quality-heal, or by scripts/web-be-083-repair-event-coordinates.sql.

INSERT INTO public.known_venues
  (name, aliases, address, city, state, zip, latitude, longitude, venue_type)
VALUES
  -- way 180651868
  ('Hilton Coliseum', ARRAY['James H. Hilton Coliseum'], '1705 Center Dr', 'Ames', 'IA', '50011', 42.0210001, -93.6347686, 'arena'),
  -- way 1040235648; street number from OSM node 12879217230 on the same site
  ('MidAmerican Energy Company RecPlex', ARRAY['The MidAmerican Energy Company RecPlex', 'MidAmerican Energy RecPlex', 'MidAmerican RecPlex'], '6500 Grand Ave', 'West Des Moines', 'IA', '50266', 41.5394901, -93.7994765, 'arena'),
  -- way 180654356
  ('Stephens Auditorium', ARRAY['C.Y. Stephens Auditorium', 'CY Stephens Auditorium'], '1900 Center Dr', 'Ames', 'IA', '50011', 42.0201988, -93.6380182, 'theater'),
  -- way 37355818 (Civic Center of Greater Des Moines)
  ('Stoner Theater', ARRAY['Stoner Theater at Des Moines Performing Arts', 'Des Moines Performing Arts Stoner Theater'], '221 Walnut St', 'Des Moines', 'IA', '50309', 41.5871908, -93.6204880, 'theater'),
  -- node 367086332
  ('Sheslow Auditorium', ARRAY['Sheslow Auditorium @ Drake University'], '2507 University Ave', 'Des Moines', 'IA', '50311', 41.6014911, -93.6521702, 'theater'),
  -- way 106779984
  ('Community Choice Credit Union Convention Center', ARRAY['Community Choice Convention Center', 'Veterans Auditorium (IA)', 'Veterans Memorial Auditorium'], '833 5th Ave', 'Des Moines', 'IA', '50309', 41.5923398, -93.6228944, 'convention_center'),
  -- node 3235585958
  ('Flix Brewhouse', ARRAY['Flix Brewhouse Des Moines'], '3800 Merle Hay Rd', 'Des Moines', 'IA', '50310', 41.6313874, -93.7017792, 'theater'),
  -- way 103413252
  ('Noce Jazz Cabaret', ARRAY['Noce Jazz & Cabaret'], '1326 Walnut St', 'Des Moines', 'IA', '50309', 41.5835816, -93.6343314, 'music_hall'),
  -- way 1153924208
  ('Spare Time Des Moines', ARRAY['Spare Time West Des Moines'], '340 Jordan Creek Pkwy', 'West Des Moines', 'IA', '50266', 41.5713468, -93.8119116, 'other'),
  -- way 324139881
  ('Gilroy''s', ARRAY['Gilroy''s Kitchen + Pub + Patio'], '1238 8th St', 'West Des Moines', 'IA', '50265', 41.5888042, -93.7138936, 'restaurant'),
  -- node 9459703213
  ('Republic on Grand', ARRAY['The Republic on Grand'], '401 E Grand Ave', 'Des Moines', 'IA', '50309', 41.5901750, -93.6127174, 'bar')
ON CONFLICT (name) DO NOTHING;

-- The seeded pins of the venues about to be handed to stored events are not
-- where the buildings are: Funny Bone is 2.0 miles off, Blank Park Zoo 1.3,
-- Temple Theater 0.2, Wooly's 0.1. Same OSM source.
UPDATE public.known_venues AS kv
SET latitude = v.lat, longitude = v.lng
FROM (VALUES
  ('Funny Bone Comedy Club', 41.5352, -93.8008, 41.5616706, -93.7844225),  -- node 1029181995
  ('Blank Park Zoo',         41.5378, -93.6297, 41.5199191, -93.6206722),  -- relation 17264795
  ('Temple Theater',         41.5847, -93.6269, 41.5859734, -93.6303118),  -- way 46114199
  ('Wooly''s',               41.5908, -93.6097, 41.5899048, -93.6108781)   -- as public.venues
) AS v(name, old_lat, old_lng, lat, lng)
WHERE kv.name = v.name
  AND kv.latitude = v.old_lat
  AND kv.longitude = v.old_lng;

UPDATE public.venues AS v
SET known_venue_id = kv.id
FROM public.known_venues AS kv
WHERE kv.name = v.name
  AND v.known_venue_id IS NULL;
