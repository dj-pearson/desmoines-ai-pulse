-- WEB-SHARE-006: the plan summary on a "Who's in?" poll for a trip.
--
-- /in/:code shows what the poll is about. For an event that is a public read
-- of events. A trip poll stores only trip_id, trip_plans is owner-only, and
-- get_shared_trip (20261220000010) reads by share code and only for a plan
-- the owner published, so a friend voting on a trip poll saw the poll title
-- and nothing else.
--
-- get_share_poll_trip answers for exactly one poll, found by its code, and
-- only when that poll targets a trip. The poll's owner created the poll on
-- their own plan (create_share_poll checks trip_plans.user_id) and handed the
-- code out, so it returns the summary a friend needs to decide:
--   * title, start_date, end_date, stop_count, day_count
--   * stops: the first 6 stops in day/order, each its day and the public
--     name of the linked event / restaurant / attraction
--   * share_code, only when the plan is is_public, so the page can link to
--     the full plan at /trips/shared/:code
-- Never returned: user_id, description, preferences, cost, any stop's notes,
-- times or booking fields, and the text of a custom stop (custom_title is the
-- owner's own words on a plan they may not have published; it counts toward
-- stop_count but is not listed). A linked row the public site hides
-- (merged/hidden/archived event, merged restaurant, inactive attraction) is
-- not named either.
--
-- Returns NULL for an unknown code, an event poll, or a trip that is gone.
--
-- COMPATIBILITY. Additive only: one new function. get_share_poll and the
-- share_polls / trip_plans policies are unchanged.

CREATE OR REPLACE FUNCTION public.get_share_poll_trip(p_code text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH poll AS (
    SELECT p.target_id
    FROM public.share_polls p
    WHERE p_code IS NOT NULL
      AND length(p_code) BETWEEN 1 AND 64
      AND p.code = lower(btrim(p_code))
      AND p.target_type = 'trip'
  ),
  plan AS (
    SELECT tp.id, tp.title, tp.start_date, tp.end_date, tp.is_public, tp.share_code
    FROM public.trip_plans tp
    JOIN poll ON poll.target_id = tp.id
  ),
  stops AS (
    SELECT
      tpi.day_number,
      tpi.order_index,
      CASE
        WHEN e.id IS NOT NULL AND e.is_merged IS NOT TRUE AND e.is_hidden IS NOT TRUE AND e.archived_at IS NULL
          THEN e.title
        WHEN r.id IS NOT NULL AND r.is_merged IS NOT TRUE THEN r.name
        WHEN a.id IS NOT NULL AND a.is_active IS NOT FALSE THEN a.name
      END AS name,
      row_number() OVER (ORDER BY tpi.day_number, tpi.order_index) AS rn
    FROM public.trip_plan_items tpi
    JOIN plan ON plan.id = tpi.trip_plan_id
    LEFT JOIN public.events e ON e.id = tpi.event_id
    LEFT JOIN public.restaurants r ON r.id = tpi.restaurant_id
    LEFT JOIN public.attractions a ON a.id = tpi.attraction_id
  )
  SELECT jsonb_build_object(
    'title', plan.title,
    'start_date', plan.start_date,
    'end_date', plan.end_date,
    'stop_count', (SELECT count(*) FROM stops)::integer,
    'day_count', (SELECT count(DISTINCT stops.day_number) FROM stops)::integer,
    'stops', coalesce((
      SELECT jsonb_agg(jsonb_build_object('day_number', s.day_number, 'name', s.name) ORDER BY s.rn)
      FROM (
        SELECT stops.* FROM stops WHERE stops.name IS NOT NULL ORDER BY stops.rn LIMIT 6
      ) s
    ), '[]'::jsonb),
    'share_code', CASE WHEN plan.is_public IS TRUE THEN plan.share_code END
  )
  FROM plan
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_share_poll_trip(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_share_poll_trip(text) TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.get_share_poll_trip(text) IS
  'Public summary of the trip a Who''s in? poll targets, by poll code, or NULL. No owner, notes, cost or custom stop text. WEB-SHARE-006.';
