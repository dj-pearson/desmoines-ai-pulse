-- LEAP-001 slice 2: what /advertise shows for the newsletter sponsor slot, and
-- a renewal that lands on an issue.
--
-- Needs 20261221180011. Safe to apply while the rate-card row is inactive:
-- newsletter_sponsor_offer answers NULL then, and the page shows nothing.
--
-- BACKWARD COMPATIBILITY: additive. renew_campaign keeps its name, argument and
-- return type, and behaves as before for every other placement.

-- ---------------------------------------------------------------------------
-- 1. The offer. One call, so the page can't show a price without its dates.
--    SECURITY DEFINER because the browser can't read newsletter_sponsor_issues
--    or newsletter_subscribers; only dates and one count come out.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.newsletter_sponsor_offer()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_rate numeric;
  v_lead integer;
  v_open date[];
  v_issues jsonb;
  v_subscribers bigint;
BEGIN
  SELECT rc.base_daily_rate, greatest(coalesce(rc.min_lead_time_days, 3), 3)
    INTO v_rate, v_lead
    FROM public.ad_rate_card rc
   WHERE rc.placement_type = 'newsletter_sponsor' AND rc.is_active AND rc.base_daily_rate > 0;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT array_agg(d) INTO v_open FROM public.newsletter_sponsor_open_dates(52) AS d;
  -- Six months of Tuesdays. Three days is create-campaign-checkout's own
  -- minimum, whatever the rate card says.
  SELECT jsonb_agg(jsonb_build_object('date', t.d, 'open', t.d = ANY (coalesce(v_open, '{}'))) ORDER BY t.d)
    INTO v_issues
    FROM (SELECT g::date AS d
            FROM generate_series(v_today + v_lead, v_today + 182, interval '1 day') AS g
           WHERE extract(isodow FROM g) = 2) AS t;

  -- Readers who clicked the confirmation link and whose address still takes
  -- mail. The digest also goes to addresses from before double opt-in
  -- (confirmed_at is NULL), so this never overstates who gets it.
  -- A count that can't be read is NULL and the page says so. It is not 0.
  BEGIN
    SELECT count(*) INTO v_subscribers
      FROM public.newsletter_subscribers n
     WHERE n.status = 'active' AND n.confirmed_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.email_suppressions s WHERE s.email = lower(n.email));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'newsletter_sponsor_offer: subscriber count failed: %', SQLERRM;
    v_subscribers := NULL;
  END;

  RETURN jsonb_build_object(
    'issue_price', v_rate,
    'issues', coalesce(v_issues, '[]'::jsonb),
    'subscribers', v_subscribers
  );
END;
$$;

COMMENT ON FUNCTION public.newsletter_sponsor_offer() IS
  'The newsletter sponsor slot as /advertise sells it: price per issue, upcoming Tuesdays and whether each is open, and active confirmed subscribers (NULL when unreadable). NULL while the slot is not on sale (LEAP-001).';

REVOKE ALL ON FUNCTION public.newsletter_sponsor_offer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.newsletter_sponsor_offer() TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. renew_campaign: the 20260920000004 body with one addition. A newsletter
--    sponsor renews onto the next open issue. The day after a Tuesday issue is
--    a Wednesday, which checkout refuses, and a draft can't be re-dated from
--    the campaign page.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.renew_campaign(p_campaign_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c public.campaigns%ROWTYPE;
  v_days integer;
  v_start date;
  v_new_id uuid;
BEGIN
  SELECT * INTO c FROM public.campaigns WHERE id = p_campaign_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'renew_campaign: campaign % not found', p_campaign_id;
  END IF;

  IF NOT (public.is_admin() OR (auth.uid() IS NOT NULL AND auth.uid() = c.user_id)) THEN
    RAISE EXCEPTION 'renew_campaign: not authorized';
  END IF;

  -- Only a campaign that has actually run. Renewing a draft or an unpaid one
  -- would just make a second draft, and renewing a rejected one would carry a
  -- creative nobody approved into a new campaign.
  IF c.status::text NOT IN ('active', 'paused', 'completed') THEN
    RAISE EXCEPTION 'renew_campaign: a % campaign cannot be renewed', c.status;
  END IF;

  IF c.start_date IS NULL OR c.end_date IS NULL THEN
    RAISE EXCEPTION 'renew_campaign: campaign % has no dates to copy', p_campaign_id;
  END IF;

  -- Same length as the original. greatest(1, ...) so a one-day campaign renews
  -- as one day rather than zero.
  v_days := greatest(1, (c.end_date::date - c.start_date::date) + 1);
  -- The day after the original ends, or today if it ended a while ago.
  v_start := greatest(current_date, c.end_date::date + 1);

  IF EXISTS (SELECT 1 FROM public.campaign_placements p
              WHERE p.campaign_id = c.id AND p.placement_type::text = 'newsletter_sponsor')
  THEN
    IF public.newsletter_sponsor_offer() IS NULL THEN
      RAISE EXCEPTION 'renew_campaign: newsletter sponsorship is not on sale right now';
    END IF;
    v_days := 1;
    SELECT min(d) INTO v_start FROM public.newsletter_sponsor_open_dates(52) AS d WHERE d >= v_start;
    IF v_start IS NULL THEN
      RAISE EXCEPTION 'renew_campaign: no newsletter issue is open in the next year';
    END IF;
  END IF;

  INSERT INTO public.campaigns (user_id, name, status, start_date, end_date, original_campaign_id, traffic_tier)
  VALUES (
    c.user_id,
    c.name,
    'draft',
    v_start,
    (v_start + (v_days - 1))::date,
    c.id,
    c.traffic_tier
  )
  RETURNING id INTO v_new_id;

  -- Placement TYPES only. Every price column is left to the pricing trigger.
  INSERT INTO public.campaign_placements (campaign_id, placement_type)
  SELECT v_new_id, p.placement_type
    FROM public.campaign_placements p
   WHERE p.campaign_id = c.id;

  -- The source has been renewed; it should not keep prompting.
  UPDATE public.campaigns
  SET renewal_eligible = false, updated_at = now()
  WHERE id = c.id;

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.renew_campaign(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.renew_campaign(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.renew_campaign(uuid) TO authenticated;

COMMENT ON FUNCTION public.renew_campaign(uuid) IS
  'Clone a campaign as an unpaid draft for the same length, priced from the rate card at today''s rates (WEB-ADS-011 AC3). A newsletter sponsor renews onto the next open issue (LEAP-001). Owner or admin.';

NOTIFY pgrst, 'reload schema';
