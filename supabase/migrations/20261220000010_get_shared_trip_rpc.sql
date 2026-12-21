-- Public read of a shared trip plan by its share code (WEB-SHARE-002).
--
-- WHY THIS EXISTS. The trip planner's Share button publishes a plan
-- (is_public = true) and hands out /trips/shared/:code, but D1
-- (20261014000001) deliberately left trip_plans and trip_plan_items with
-- owner-only SELECT policies TO authenticated, so a logged-out friend opening
-- the link could read nothing. Loosening those policies would let anon list
-- every public plan with its preferences, which is the hole D1 closed.
--
-- Instead this one SECURITY DEFINER function answers for exactly one plan,
-- found by its unguessable share code (80 random bits from
-- generate_trip_share_code), and only while is_public = true. It returns the
-- fields a friend needs to read the plan and nothing else:
--   * plan: share_code, title, description, start_date, end_date
--   * stops: day, order, type, name, start/end time, duration, and the
--     event/restaurant/attraction id plus what the site needs to build its
--     detail link (slug, or title/date/event_start_utc for events)
-- Never returned: user_id, preferences, status, total_estimated_cost, a
-- stop's notes, estimated_cost, booking_url, custom_description,
-- custom_location, ai_reason. A linked row that the public site hides
-- (merged/hidden/archived event, merged restaurant, inactive attraction)
-- keeps its name but loses its id, so the page renders it without a link.
--
-- Returns NULL for an unknown, unshared or malformed code; the page shows its
-- not-found state for that.
--
-- COMPATIBILITY. Additive only: a new function. The trip_plans and
-- trip_plan_items policies are unchanged.

CREATE OR REPLACE FUNCTION public.get_shared_trip(p_share_code text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'share_code', tp.share_code,
    'title', tp.title,
    'description', tp.description,
    'start_date', tp.start_date,
    'end_date', tp.end_date,
    'items', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'day_number', tpi.day_number,
          'order_index', tpi.order_index,
          'item_type', tpi.item_type,
          'name', COALESCE(e.title, r.name, a.name, tpi.custom_title),
          'start_time', tpi.start_time,
          'end_time', tpi.end_time,
          'duration_minutes', tpi.duration_minutes,
          'event_id', CASE
            WHEN e.id IS NOT NULL
              AND e.is_merged IS NOT TRUE
              AND e.is_hidden IS NOT TRUE
              AND e.archived_at IS NULL
            THEN e.id END,
          'event_date', e.date,
          'event_start_utc', e.event_start_utc,
          'restaurant_id', CASE
            WHEN r.id IS NOT NULL AND r.is_merged IS NOT TRUE THEN r.id END,
          'restaurant_slug', r.slug,
          'attraction_id', CASE
            WHEN a.id IS NOT NULL AND a.is_active IS NOT FALSE THEN a.id END,
          'attraction_slug', a.slug
        )
        ORDER BY tpi.day_number, tpi.order_index
      )
      FROM public.trip_plan_items tpi
      LEFT JOIN public.events e ON e.id = tpi.event_id
      LEFT JOIN public.restaurants r ON r.id = tpi.restaurant_id
      LEFT JOIN public.attractions a ON a.id = tpi.attraction_id
      WHERE tpi.trip_plan_id = tp.id
    ), '[]'::jsonb)
  )
  FROM public.trip_plans tp
  WHERE p_share_code IS NOT NULL
    AND length(p_share_code) BETWEEN 1 AND 64
    AND tp.share_code = p_share_code
    AND tp.is_public = true
  LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION public.get_shared_trip(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_shared_trip(text) TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.get_shared_trip(text) IS
  'Public fields of one shared (is_public) trip plan by share code, or NULL. No owner, preferences or cost fields. WEB-SHARE-002.';
