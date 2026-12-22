-- WEB-ADS-042 criterion 3: which campaign and which paywall bring subscribers.
--
-- get_subscription_source_breakdown(p_days integer DEFAULT 30) RETURNS jsonb
--   Admin only (is_admin(), else 42501). p_days is clamped to 1..365.
--     {
--       "days": 30, "checkouts": N, "active": N,
--       "by_feature": [{label, checkouts, active}],
--       "by_source":  [{label, checkouts, active}]
--     }
--
-- POPULATION. user_subscriptions rows that a Stripe checkout created
-- (platform 'web' with a stripe_subscription_id), whose row was created in the
-- window. The funnel_* rows in user_analytics carry the same labels but exist
-- only for visitors who accepted analytics cookies, so the two never match and
-- the page says which one this is. App Store and Google Play rows have no
-- source and are left out rather than counted as unknown. A row is one member:
-- somebody who cancels and subscribes again keeps the first created_at and
-- takes the newest checkout's labels.
--
-- "checkouts" includes trials that were never charged; "active" is status
-- 'active' today, which a trial reaches only when its first invoice is paid.
--
-- label is null when the row holds no label. That is "not recorded", which is
-- wider than "direct": it also covers untagged links and rows written before
-- 20261221150010. Labels keep their typed case in the table, so they are
-- lower-cased here and Facebook and facebook are one row.
--
-- WHY AN RPC. user_subscriptions lets a member read only their own row, and
-- PostgREST cannot group. SECURITY DEFINER behind is_admin() returns counts
-- and labels, never a member.
--
-- BACKWARD COMPATIBILITY: additive, one new function. Needs the columns from
-- 20261221150010, which sorts before it.

CREATE OR REPLACE FUNCTION public.get_subscription_source_breakdown(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_days integer := greatest(1, least(coalesce(p_days, 30), 365));
  v_result jsonb;
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'get_subscription_source_breakdown: admin only' USING ERRCODE = '42501';
  END IF;

  WITH subs AS (
    SELECT lower(s.paywall_feature) AS feature,
           lower(s.utm_source) AS source,
           (s.status IS NOT DISTINCT FROM 'active')::int AS is_active
      FROM public.user_subscriptions s
     WHERE s.platform = 'web'
       AND s.stripe_subscription_id IS NOT NULL
       AND s.created_at >= now() - make_interval(days => v_days)
  ),
  by_feature AS (
    SELECT feature AS label, count(*) AS checkouts, sum(is_active) AS active
      FROM subs GROUP BY feature
  ),
  by_source AS (
    SELECT source AS label, count(*) AS checkouts, sum(is_active) AS active
      FROM subs GROUP BY source
  )
  SELECT jsonb_build_object(
    'days', v_days,
    'checkouts', (SELECT count(*) FROM subs),
    'active', (SELECT coalesce(sum(is_active), 0) FROM subs),
    'by_feature', (SELECT coalesce(jsonb_agg(f ORDER BY f.checkouts DESC, f.label), '[]'::jsonb) FROM by_feature f),
    'by_source', (SELECT coalesce(jsonb_agg(c ORDER BY c.checkouts DESC, c.label), '[]'::jsonb) FROM by_source c)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.get_subscription_source_breakdown(integer) IS
  'WEB-ADS-042: admin-only counts of web subscription checkouts by paywall feature and by utm_source. A null label means not recorded.';

REVOKE ALL ON FUNCTION public.get_subscription_source_breakdown(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_subscription_source_breakdown(integer) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
