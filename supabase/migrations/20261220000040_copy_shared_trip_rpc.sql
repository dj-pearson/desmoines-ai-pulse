-- "Copy this plan" from a shared trip (WEB-SHARE-004).
--
-- A friend who opened /trips/shared/:code can save their own copy to edit.
-- trip_plans and trip_plan_items keep their owner-only policies (D1,
-- 20261014000001), so the caller cannot read the shared plan's rows, let alone
-- copy them. This SECURITY DEFINER function does it for exactly one plan,
-- found by its share code, and only while that plan is_public = true.
--
-- WHAT IS COPIED. Only what get_shared_trip (20261220000010) already shows a
-- signed-out reader, so copying a plan never reveals more than opening its
-- link did:
--   * plan: title (prefixed 'Copy of '), description, start_date, end_date
--   * stops: day, order, type, start/end time, duration, the linked
--     event/restaurant/attraction id, and custom_title
-- Never copied: the owner's preferences, total_estimated_cost, tips,
-- packing_list, and a stop's notes, estimated_cost, booking_url,
-- custom_description, custom_location and ai_reason. A linked row the public
-- site hides (merged/hidden/archived event, merged restaurant, inactive
-- attraction) is copied as its name in custom_title without the link, the same
-- rule get_shared_trip applies.
--
-- The copy belongs to auth.uid(), is private (is_public false), is a draft,
-- and is ai_generated false: it is the caller's own plan from here on.
-- Returns the new trip id, or NULL for an unknown, unshared or malformed code.
-- A caller with no session gets 42501.
--
-- SHARE CODE. The copy gets a fresh code from generate_trip_share_code(), the
-- same way generate-itinerary mints one, and stays private until its owner
-- presses Share. It cannot be left NULL: trip_plans_guard_immutable pins
-- share_code for every non-service caller, and the planner's Share button only
-- flips is_public and reads the existing code, so a copy without one could
-- never be passed on. A code alone exposes nothing; get_shared_trip and this
-- function both require is_public = true.
--
-- COMPATIBILITY. Additive only: a new function. No policy, table or existing
-- function changes.

CREATE OR REPLACE FUNCTION public.copy_shared_trip(p_share_code text)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_source public.trip_plans%ROWTYPE;
  v_new_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'sign in to copy a plan' USING ERRCODE = '42501';
  END IF;

  IF p_share_code IS NULL OR length(p_share_code) NOT BETWEEN 1 AND 64 THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_source
    FROM public.trip_plans tp
   WHERE tp.share_code = p_share_code
     AND tp.is_public = true
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.trip_plans (
    user_id, title, description, start_date, end_date,
    status, is_public, share_code, ai_generated
  ) VALUES (
    v_uid,
    'Copy of ' || v_source.title,
    v_source.description,
    v_source.start_date,
    v_source.end_date,
    'draft',
    false,
    public.generate_trip_share_code(),
    false
  )
  RETURNING id INTO v_new_id;

  INSERT INTO public.trip_plan_items (
    trip_plan_id, day_number, order_index, item_type,
    event_id, restaurant_id, attraction_id, custom_title,
    start_time, end_time, duration_minutes
  )
  SELECT
    v_new_id,
    s.day_number,
    s.order_index,
    s.item_type,
    s.event_id,
    s.restaurant_id,
    s.attraction_id,
    -- A stop whose link was dropped keeps its name as a custom title.
    COALESCE(
      s.custom_title,
      CASE WHEN s.event_id IS NULL AND s.restaurant_id IS NULL AND s.attraction_id IS NULL
           THEN s.linked_name END
    ),
    s.start_time,
    s.end_time,
    s.duration_minutes
  FROM (
    SELECT
      tpi.day_number,
      tpi.order_index,
      tpi.item_type,
      CASE
        WHEN e.id IS NOT NULL
          AND e.is_merged IS NOT TRUE
          AND e.is_hidden IS NOT TRUE
          AND e.archived_at IS NULL
        THEN e.id END AS event_id,
      CASE WHEN r.id IS NOT NULL AND r.is_merged IS NOT TRUE THEN r.id END AS restaurant_id,
      CASE WHEN a.id IS NOT NULL AND a.is_active IS NOT FALSE THEN a.id END AS attraction_id,
      tpi.custom_title,
      COALESCE(e.title, r.name, a.name) AS linked_name,
      tpi.start_time,
      tpi.end_time,
      tpi.duration_minutes
    FROM public.trip_plan_items tpi
    LEFT JOIN public.events e ON e.id = tpi.event_id
    LEFT JOIN public.restaurants r ON r.id = tpi.restaurant_id
    LEFT JOIN public.attractions a ON a.id = tpi.attraction_id
    WHERE tpi.trip_plan_id = v_source.id
  ) s
  ORDER BY s.day_number, s.order_index;

  RETURN v_new_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.copy_shared_trip(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.copy_shared_trip(text) TO authenticated;

COMMENT ON FUNCTION public.copy_shared_trip(text) IS
  'Copies one shared (is_public) trip plan and its stops into a new private draft owned by the caller, with its own share code; returns the new id, or NULL. Copies only what get_shared_trip shows. WEB-SHARE-004.';
