-- WEB-PERF-031: the claim RPCs hand the client a stored slug, so a link to an
-- attraction opens that attraction and not its namesake.
--
-- attractions.slug (20260919000008) is the column AttractionDetails resolves
-- by, and the backfill suffixed duplicate names: the second "Union Park" is
-- union-park-2. The claim page (/business/claim/...) and the admin outreach
-- list built "View the listing" from createSlug(name) because neither function
-- returned the slug, so for a duplicate name both opened the other park.
--
--   get_listing_claim_teaser          adds a 'slug' key to its jsonb
--                                     (restaurant and attraction).
--   list_unclaimed_listings_by_views  returns a.slug in the attraction branch
--                                     instead of NULL::text. Same columns and
--                                     types; a value that was always null is
--                                     now filled.
--
-- BACKWARD COMPATIBILITY (CLAUDE.md): CREATE OR REPLACE with the same
-- signatures and return types. Older readers ignore the new jsonb key
-- (parseClaimTeaser reads only the keys it knows), and until this is applied
-- the client falls back to the name-derived slug, which is what it did before.

CREATE OR REPLACE FUNCTION public.get_listing_claim_teaser(
  p_listing_type text,
  p_listing_id   uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today   date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_name    text;
  v_slug    text;
  v_closed  boolean := false;
  v_claimed boolean;
  v_views   bigint;
BEGIN
  IF p_listing_type = 'restaurant' THEN
    SELECT r.name, r.slug,
           COALESCE(lower(trim(r.status)), '') IN ('closed', 'permanently_closed', 'closed_permanently')
             OR COALESCE(upper(trim(r.business_status)), '') = 'CLOSED_PERMANENTLY'
      INTO v_name, v_slug, v_closed
    FROM public.restaurants r WHERE r.id = p_listing_id;
  ELSIF p_listing_type = 'attraction' THEN
    SELECT a.name, a.slug, a.is_active IS NOT DISTINCT FROM false
      INTO v_name, v_slug, v_closed
    FROM public.attractions a WHERE a.id = p_listing_id;
  ELSE
    RETURN NULL;
  END IF;

  IF v_name IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.business_claims c
    WHERE c.listing_type = p_listing_type
      AND c.listing_id = p_listing_id
      AND c.status = 'verified'
  ) INTO v_claimed;

  IF NOT v_claimed AND NOT v_closed THEN
    SELECT COALESCE(SUM(cm.metric_value), 0) INTO v_views
    FROM public.content_metrics cm
    WHERE cm.content_type = p_listing_type
      AND cm.content_id = p_listing_id
      AND cm.metric_type = 'view'
      AND cm.date BETWEEN v_today - 29 AND v_today;
  END IF;

  RETURN jsonb_build_object(
    'name', v_name,
    'slug', v_slug,
    'claimed', v_claimed,
    'closed', v_closed,
    'views_30d_floor', CASE WHEN v_views >= 10 THEN (v_views / 10) * 10 ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_listing_claim_teaser(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_listing_claim_teaser(text, uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.list_unclaimed_listings_by_views(
  p_listing_type text    DEFAULT 'restaurant',
  p_days         integer DEFAULT 30,
  p_limit        integer DEFAULT 50
)
RETURNS TABLE (
  listing_id uuid,
  name       text,
  slug       text,
  website    text,
  phone      text,
  views      bigint,
  pending_claims integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_days  integer := LEAST(GREATEST(COALESCE(p_days, 30), 7), 90);
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles r
    WHERE r.user_id = auth.uid()
      AND r.role = ANY (ARRAY['admin'::user_role, 'root_admin'::user_role])
  ) THEN
    RAISE EXCEPTION 'admin_only' USING ERRCODE = '42501';
  END IF;

  IF p_listing_type = 'restaurant' THEN
    RETURN QUERY
    WITH v AS (
      SELECT cm.content_id, SUM(cm.metric_value)::bigint AS views
      FROM public.content_metrics cm
      WHERE cm.content_type = 'restaurant'
        AND cm.metric_type = 'view'
        AND cm.date BETWEEN v_today - (v_days - 1) AND v_today
      GROUP BY cm.content_id
    )
    SELECT r.id, r.name, r.slug, r.website, r.phone, COALESCE(v.views, 0),
           (SELECT count(*)::integer FROM public.business_claims c
            WHERE c.listing_type = 'restaurant' AND c.listing_id = r.id AND c.status = 'pending')
    FROM public.restaurants r
    LEFT JOIN v ON v.content_id = r.id
    WHERE NOT EXISTS (
            SELECT 1 FROM public.business_claims c
            WHERE c.listing_type = 'restaurant' AND c.listing_id = r.id AND c.status = 'verified')
      AND COALESCE(lower(trim(r.status)), '') NOT IN ('closed', 'permanently_closed', 'closed_permanently')
      AND COALESCE(upper(trim(r.business_status)), '') <> 'CLOSED_PERMANENTLY'
    ORDER BY COALESCE(v.views, 0) DESC, r.name
    LIMIT v_limit;
  ELSIF p_listing_type = 'attraction' THEN
    RETURN QUERY
    WITH v AS (
      SELECT cm.content_id, SUM(cm.metric_value)::bigint AS views
      FROM public.content_metrics cm
      WHERE cm.content_type = 'attraction'
        AND cm.metric_type = 'view'
        AND cm.date BETWEEN v_today - (v_days - 1) AND v_today
      GROUP BY cm.content_id
    )
    SELECT a.id, a.name, a.slug, a.website, NULL::text, COALESCE(v.views, 0),
           (SELECT count(*)::integer FROM public.business_claims c
            WHERE c.listing_type = 'attraction' AND c.listing_id = a.id AND c.status = 'pending')
    FROM public.attractions a
    LEFT JOIN v ON v.content_id = a.id
    WHERE NOT EXISTS (
            SELECT 1 FROM public.business_claims c
            WHERE c.listing_type = 'attraction' AND c.listing_id = a.id AND c.status = 'verified')
      AND a.is_active IS DISTINCT FROM false
    ORDER BY COALESCE(v.views, 0) DESC, a.name
    LIMIT v_limit;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.list_unclaimed_listings_by_views(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_unclaimed_listings_by_views(text, integer, integer) TO authenticated;
