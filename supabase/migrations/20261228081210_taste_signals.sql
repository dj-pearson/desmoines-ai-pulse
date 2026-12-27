-- "What shapes your picks": every signal behind For You, readable and removable.
--
-- get_personalized_recommendations_v2 ranks from swipes (90 days, decayed) and
-- from saved and viewed events. People could switch personalization off, but
-- could not see why something was suggested or undo one wrong conclusion.
--
-- _taste_evidence is the one definition of what counts. The ranking and the
-- list both read it, so the list cannot describe signals the ranking does not
-- use, or miss one that it does.
--
-- Removing a signal deletes nothing: user_taste_exclusions records when, and
-- evidence at or before that moment is ignored. Saved events stay saved, and
-- anything newer counts again.
--
-- BACKWARD COMPATIBILITY: additive. v2 keeps its arguments, columns, grants and
-- scoring; with no exclusions its scores are those of 20261108000105. The one
-- difference is that somebody with no signal at all now gets no rows, which
-- every caller already treats as "show trending". v1 is not touched.

CREATE TABLE IF NOT EXISTS public.user_taste_exclusions (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- events.category, or '' for events that have none.
  category TEXT NOT NULL,
  excluded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- When the first removal was made. The data export orders by it.
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, category)
);

ALTER TABLE public.user_taste_exclusions ENABLE ROW LEVEL SECURITY;

-- Read only. Writes go through forget_taste_signal.
DROP POLICY IF EXISTS "user_taste_exclusions_owner_read" ON public.user_taste_exclusions;
CREATE POLICY "user_taste_exclusions_owner_read" ON public.user_taste_exclusions
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

COMMENT ON TABLE public.user_taste_exclusions IS
  'Taste signals a person removed. Evidence in the category at or before excluded_at is ignored by _taste_evidence.';

-- One row per piece of evidence. `weight` is the swipe score after decay
-- (linear, 1 to 0 over 90 days) and 0 for history, which scores by category.
CREATE OR REPLACE FUNCTION public._taste_evidence(p_user_id uuid)
RETURNS TABLE(event_id uuid, category text, kind text, action text, weight numeric, happened_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  WITH rows AS (
    SELECT
      si.item_id AS event_id,
      COALESCE(e.category, '') AS category,
      'swipe'::text AS kind,
      si.action AS action,
      (CASE si.action
        WHEN 'boost' THEN 50
        WHEN 'like' THEN 30
        WHEN 'detail' THEN 10
        WHEN 'skip' THEN -40
        ELSE 0
      END * GREATEST(0, 1.0 - EXTRACT(DAY FROM (NOW() - si.created_at)) / 90.0))::numeric AS weight,
      si.created_at AS happened_at
    FROM swipe_interactions si
    LEFT JOIN events e ON e.id = si.item_id
    WHERE si.user_id = p_user_id
      AND si.item_type = 'event'
      AND si.created_at >= NOW() - INTERVAL '90 days'
    UNION ALL
    SELECT uei.event_id, e.category, 'history', uei.interaction_type, 0,
           COALESCE(uei.created_at, '-infinity'::timestamptz)
    FROM user_event_interactions uei
    JOIN events e ON e.id = uei.event_id
    WHERE uei.user_id = p_user_id
      AND uei.interaction_type IN ('favorite', 'view')
      -- It scores by matching a category, so without one it has no effect.
      AND COALESCE(e.category, '') <> ''
  )
  SELECT r.event_id, r.category, r.kind, r.action, r.weight, r.happened_at
  FROM rows r
  WHERE NOT EXISTS (
    SELECT 1 FROM user_taste_exclusions x
    WHERE x.user_id = p_user_id
      AND x.category = r.category
      AND r.happened_at <= x.excluded_at
  );
$$;

-- It takes any user id, so only the functions below may call it.
REVOKE ALL ON FUNCTION public._taste_evidence(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_my_taste_signals()
RETURNS TABLE(category text, likes integer, boosts integer, opens integer, skips integer, saves integer, views integer, last_signal_at timestamptz, direction text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    t.category,
    COUNT(*) FILTER (WHERE t.action = 'like')::integer,
    COUNT(*) FILTER (WHERE t.action = 'boost')::integer,
    COUNT(*) FILTER (WHERE t.action = 'detail')::integer,
    COUNT(*) FILTER (WHERE t.action = 'skip')::integer,
    COUNT(*) FILTER (WHERE t.action = 'favorite')::integer,
    COUNT(*) FILTER (WHERE t.action = 'view')::integer,
    NULLIF(MAX(t.happened_at), '-infinity'::timestamptz),
    CASE WHEN SUM(t.weight) < 0 AND COUNT(*) FILTER (WHERE t.kind = 'history') = 0
         THEN 'less' ELSE 'more' END
  FROM public._taste_evidence(auth.uid()) t
  GROUP BY t.category
  ORDER BY MAX(t.happened_at) DESC, t.category;
$$;

REVOKE ALL ON FUNCTION public.get_my_taste_signals() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_taste_signals() TO authenticated;

CREATE OR REPLACE FUNCTION public.forget_taste_signal(p_category text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '28000';
  END IF;
  IF length(p_category) > 200 THEN
    RAISE EXCEPTION 'category too long' USING ERRCODE = '22001';
  END IF;

  INSERT INTO user_taste_exclusions AS x (user_id, category, excluded_at)
  SELECT v_user_id, c.category, now()
  FROM (
    SELECT p_category AS category WHERE p_category IS NOT NULL
    UNION
    SELECT s.category FROM public.get_my_taste_signals() s WHERE p_category IS NULL
  ) c
  ON CONFLICT (user_id, category) DO UPDATE SET excluded_at = EXCLUDED.excluded_at;
END;
$$;

REVOKE ALL ON FUNCTION public.forget_taste_signal(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forget_taste_signal(text) TO authenticated;

-- 20261108000105's body, reading _taste_evidence in place of its own CTEs.
CREATE OR REPLACE FUNCTION public.get_personalized_recommendations_v2(p_user_lat real DEFAULT NULL::real, p_user_lon real DEFAULT NULL::real, p_limit integer DEFAULT 12)
 RETURNS TABLE(id uuid, title text, date timestamp with time zone, location text, category text, image_url text, price text, venue text, is_featured boolean, event_start_utc timestamp with time zone, event_start_local timestamp without time zone, city text, latitude real, longitude real, enhanced_description text, recommendation_score double precision, recommendation_reason text, is_sponsored boolean, sponsored_until timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RETURN;
  END IF;
  -- The "Personalized suggestions" switch. Only an explicit JSON true opts in,
  -- the same rule as readOptIn (src/lib/communicationPreferences.ts): a missing
  -- key, a null or the string "true" all answer with no rows, and the caller's
  -- empty-answer path shows trending.
  IF NOT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.user_id = v_user_id
      AND p.communication_preferences -> 'event_recommendations' = 'true'::jsonb
  ) THEN
    RETURN;
  END IF;
  -- _taste_evidence is what get_my_taste_signals lists, so a signal somebody
  -- removed there stops counting here. With nothing left to go on, return no
  -- rows: the caller shows trending instead of calling a generic list personal.
  RETURN QUERY
  WITH evidence AS MATERIALIZED (
    SELECT t.event_id, t.category, t.kind, t.weight
    FROM public._taste_evidence(v_user_id) t
  ),
  per_item_swipe AS (
    SELECT ev.event_id AS item_id, SUM(ev.weight) AS item_score
    FROM evidence ev
    WHERE ev.kind = 'swipe'
    GROUP BY ev.event_id
  ),
  per_category_swipe AS (
    SELECT ev.category AS category, SUM(ev.weight) / GREATEST(1, COUNT(*)) AS category_score
    FROM evidence ev
    WHERE ev.kind = 'swipe' AND ev.category <> ''
    GROUP BY ev.category
  ),
  legacy_categories AS (
    SELECT ARRAY_AGG(DISTINCT ev.category) AS cats
    FROM evidence ev
    WHERE ev.kind = 'history'
  )
  SELECT
    e.id,
    e.title,
    e.date,
    e.location,
    e.category,
    e.image_url,
    e.price,
    e.venue,
    e.is_featured,
    e.event_start_utc,
    e.event_start_local,
    e.city,
    e.latitude,
    e.longitude,
    e.enhanced_description,
    -- Combined score: legacy category match + swipe per-item + swipe per-category + featured boost + recency
    (
      CASE WHEN e.category IN (SELECT unnest(cats) FROM legacy_categories) THEN 25 ELSE 0 END
      + COALESCE(pis.item_score, 0)
      + COALESCE(pcs.category_score, 0)
      + CASE WHEN e.is_featured THEN 15 ELSE 0 END
      + CASE
          WHEN e.date <= NOW() + INTERVAL '7 days' THEN 10
          WHEN e.date <= NOW() + INTERVAL '30 days' THEN 5
          ELSE 0
        END
      -- Random jitter so the same 12 events don't show every refresh
      + (random() * 5)
    )::FLOAT AS recommendation_score,
    CASE
      WHEN COALESCE(pcs.category_score, 0) > 20 THEN 'Based on your interest in ' || e.category
      WHEN e.is_featured THEN 'Featured this week'
      WHEN e.date <= NOW() + INTERVAL '7 days' THEN 'Coming up soon'
      ELSE 'Popular in Des Moines'
    END AS recommendation_reason,
    -- The two columns v1 lacks; the web card reads them for the badge.
    e.is_sponsored,
    e.sponsored_until
  FROM events e
  LEFT JOIN per_item_swipe pis ON pis.item_id = e.id
  LEFT JOIN per_category_swipe pcs ON pcs.category = e.category
  WHERE EXISTS (SELECT 1 FROM evidence)
    AND e.date >= NOW()
    -- Unpublished rows stay out (WEB-AUTO-005/006, WEB-BE-034).
    AND e.is_merged IS NOT TRUE
    AND e.is_hidden IS NOT TRUE
    AND e.archived_at IS NULL
    -- Drop items the user explicitly skipped recently
    AND COALESCE(pis.item_score, 0) > -20
  ORDER BY recommendation_score DESC
  LIMIT p_limit;
END;
$function$;
GRANT EXECUTE ON FUNCTION public.get_personalized_recommendations_v2(real, real, integer) TO anon, authenticated, service_role;
