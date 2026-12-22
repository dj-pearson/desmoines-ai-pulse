-- Venue names SeatGeek uses that known_venues does not match (WEB-BE-084).
--
-- matchKnownVenue refuses a partial match that covers under half the text, so
-- "Funny Bone - Des Moines" never resolved to Funny Bone Comedy Club. On
-- 2026-12-21 that left 24 upcoming SeatGeek events (17 Funny Bone, 6 Wooly's,
-- 1 Temple Theater) without the venue's address, coordinates or default image.
--
-- Additive: appends to an array, touches three rows, and a replay is a no-op.
-- Stored events keep their venue text. A re-scrape that now says "Funny Bone
-- Comedy Club" still matches them on source URL, date and title (eventDedup
-- tier 2), so no second copy is inserted.

UPDATE public.known_venues AS kv
SET aliases = COALESCE(kv.aliases, ARRAY[]::text[]) || ARRAY[v.alias]
FROM (VALUES
  ('Funny Bone Comedy Club', 'Funny Bone - Des Moines'),
  ('Wooly''s', 'Wooly''s - Des Moines'),
  ('Temple Theater', 'Temple Theater at Des Moines Performing Arts')
) AS v(name, alias)
WHERE kv.name = v.name
  AND NOT (COALESCE(kv.aliases, ARRAY[]::text[]) @> ARRAY[v.alias]);
