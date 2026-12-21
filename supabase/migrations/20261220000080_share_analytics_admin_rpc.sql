-- WEB-SHARE-008: admin share analytics.
--
-- WHAT THIS ADDS
--   get_share_analytics(p_days integer DEFAULT 30) RETURNS jsonb
--       Admin only (is_admin(), else 42501). Reads share_events
--       (WEB-SHARE-007, migration 20261220000030), referrals and
--       newsletter_subscribers for the last p_days days (clamped to 1..365)
--       and returns:
--         {
--           "days": 30, "since": "<timestamptz>",
--           "top_items":   {"rows": [{target_type, target_id, title, shares}]} | {"error": "..."},
--           "by_platform": {"rows": [{platform, shares}], "total": N}          | {"error": "..."},
--           "signups":     {"accounts_from_referral": N} | {"error": "..."},
--           "newsletter":  {"from_share": N, "from_referral": N} | {"error": "..."},
--           "sources":     {"busiest_source_shares": N, "distinct_sources": N} | {"error": "..."}
--         }
--       Each section is computed in its own block, so one unreadable source
--       (a table not migrated yet, a renamed column) reports its own error and
--       the page shows "Unavailable - <reason>" for that figure instead of 0,
--       while the others still render.
--
-- WHY AN RPC. share_events is admin-read under RLS, but referrals and
-- newsletter_subscribers are not readable this way from the browser, and the
-- top-20 aggregate is a GROUP BY PostgREST cannot express. A SECURITY DEFINER
-- function with an is_admin() gate keeps the service key out of the browser.
--
-- "Sign-ups from shares" means what can be measured today: account sign-ups
-- attributed through a referral code (referrals, written by
-- attribute_referral; a share link carries the sharer's code since
-- WEB-SHARE-001) and newsletter sign-ups whose stored utm_source is 'share'
-- (WEB-SHARE-001 links) or 'referral' (invite links, WEB-ADS-021). Visits
-- from shares are not recorded server-side anywhere, so there is no figure
-- for them here; the page says so.
--
-- BACKWARD COMPATIBILITY. Additive: one new function. No existing object
-- changes.

CREATE OR REPLACE FUNCTION public.get_share_analytics(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_days integer := greatest(1, least(coalesce(p_days, 30), 365));
  v_since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  v_top jsonb;
  v_platform jsonb;
  v_signups jsonb;
  v_newsletter jsonb;
  v_sources jsonb;
  v_rows jsonb;
  v_total bigint;
  v_a bigint;
  v_b bigint;
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'get_share_analytics: admin only' USING ERRCODE = '42501';
  END IF;

  -- Top 20 shared items, with a title where the target is a listing.
  BEGIN
    SELECT coalesce(jsonb_agg(t ORDER BY t.shares DESC, t.target_type, t.target_id), '[]'::jsonb)
      INTO v_rows
      FROM (
        SELECT s.target_type,
               s.target_id,
               CASE s.target_type
                 WHEN 'event' THEN (SELECT e.title FROM public.events e WHERE e.id::text = s.target_id)
                 WHEN 'restaurant' THEN (SELECT r.name FROM public.restaurants r WHERE r.id::text = s.target_id)
                 WHEN 'attraction' THEN (SELECT a.name FROM public.attractions a WHERE a.id::text = s.target_id)
                 ELSE NULL
               END AS title,
               count(*)::bigint AS shares
          FROM public.share_events s
         WHERE s.created_at >= v_since
         GROUP BY s.target_type, s.target_id
         ORDER BY count(*) DESC, s.target_type, s.target_id
         LIMIT 20
      ) t;
    v_top := jsonb_build_object('rows', v_rows);
  EXCEPTION WHEN OTHERS THEN
    v_top := jsonb_build_object('error', SQLERRM);
  END;

  -- Shares by platform.
  BEGIN
    SELECT coalesce(jsonb_agg(p ORDER BY p.shares DESC, p.platform), '[]'::jsonb),
           coalesce(sum(p.shares), 0)::bigint
      INTO v_rows, v_total
      FROM (
        SELECT s.platform, count(*)::bigint AS shares
          FROM public.share_events s
         WHERE s.created_at >= v_since
         GROUP BY s.platform
      ) p;
    v_platform := jsonb_build_object('rows', v_rows, 'total', v_total);
  EXCEPTION WHEN OTHERS THEN
    v_platform := jsonb_build_object('error', SQLERRM);
  END;

  -- Account sign-ups attributed to a referral code.
  BEGIN
    SELECT count(*)::bigint INTO v_a
      FROM public.referrals r
     WHERE r.referred_user_id IS NOT NULL
       AND coalesce(r.converted_at, r.created_at) >= v_since;
    v_signups := jsonb_build_object('accounts_from_referral', v_a);
  EXCEPTION WHEN OTHERS THEN
    v_signups := jsonb_build_object('error', SQLERRM);
  END;

  -- Newsletter sign-ups whose campaign was a share or an invite.
  BEGIN
    SELECT count(*) FILTER (WHERE n.utm_source = 'share')::bigint,
           count(*) FILTER (WHERE n.utm_source = 'referral')::bigint
      INTO v_a, v_b
      FROM public.newsletter_subscribers n
     WHERE coalesce(n.subscribed_at, n.created_at) >= v_since
       AND n.utm_source IN ('share', 'referral');
    v_newsletter := jsonb_build_object('from_share', v_a, 'from_referral', v_b);
  EXCEPTION WHEN OTHERS THEN
    v_newsletter := jsonb_build_object('error', SQLERRM);
  END;

  -- How concentrated the shares are: a high busiest-source count against a
  -- low distinct count is one person or script inflating the numbers
  -- (record_share caps a source at 20 an hour, not in total).
  BEGIN
    SELECT coalesce(max(c.n), 0)::bigint, count(*)::bigint
      INTO v_a, v_b
      FROM (
        SELECT count(*) AS n
          FROM public.share_events s
         WHERE s.created_at >= v_since
           AND s.source_hash IS NOT NULL
         GROUP BY s.source_hash
      ) c;
    v_sources := jsonb_build_object('busiest_source_shares', v_a, 'distinct_sources', v_b);
  EXCEPTION WHEN OTHERS THEN
    v_sources := jsonb_build_object('error', SQLERRM);
  END;

  RETURN jsonb_build_object(
    'days', v_days,
    'since', v_since,
    'top_items', v_top,
    'by_platform', v_platform,
    'signups', v_signups,
    'newsletter', v_newsletter,
    'sources', v_sources
  );
END;
$$;

COMMENT ON FUNCTION public.get_share_analytics(integer) IS
  'WEB-SHARE-008: admin-only share analytics for the last p_days days: top 20 shared items, shares by platform, referral and share/referral newsletter sign-ups. Each section carries its own error instead of a false zero.';

REVOKE ALL ON FUNCTION public.get_share_analytics(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_share_analytics(integer) TO authenticated, service_role;
