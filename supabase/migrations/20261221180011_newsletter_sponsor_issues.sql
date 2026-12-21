-- LEAP-001: sell one presenting sponsor per weekly digest issue.
--
-- NOT ON SALE WHEN THIS IS APPLIED. The rate-card row is seeded inactive at 0,
-- and both the price and the reservation refuse it until the owner sets a rate:
--   UPDATE public.ad_rate_card SET base_daily_rate = <per issue>, is_active = true
--    WHERE placement_type = 'newsletter_sponsor';
--
-- One issue is one day of campaign: start_date = end_date = the Tuesday the
-- digest goes out, so days_count is 1 and base_daily_rate is the issue price.
--
-- BACKWARD COMPATIBILITY: additive. calculate_campaign_pricing keeps its name,
-- arguments and returned columns, and its answer for every existing placement.

-- ---------------------------------------------------------------------------
-- 1. The rate-card row.
-- ---------------------------------------------------------------------------
-- The CHECK listed the placements by name, so each new one needs it replaced.
-- Dropping it only loosens: admins alone write this table, and
-- check-placement-enum compares what is on sale with the enum and the card.
ALTER TABLE public.ad_rate_card
  DROP CONSTRAINT IF EXISTS ad_rate_card_placement_type_check;

INSERT INTO public.ad_rate_card
  (placement_type, base_daily_rate, min_days, max_days, min_lead_time_days,
   discount_7_day, discount_14_day, discount_30_day, is_active)
VALUES
  ('newsletter_sponsor', 0, 1, 1, 3, 0, 0, 0, false)
ON CONFLICT (placement_type) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. The price.
--
-- The live calculate_campaign_pricing(placement_type, integer) was never in the
-- ledger. Asked through PostgREST on 2026-12-21, it answers for the three
-- banners and raises 20000 "case not found" for sponsored_listing: it prices
-- from a CASE over the placement, not from ad_rate_card, so it can't price a
-- new one. Its body can't be read from here, so it is kept whole under another
-- name and still answers for everything it answered before. The function
-- callers use (the pricing trigger, checkout, the page's quote) is a wrapper
-- that adds newsletter_sponsor from the rate card.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.calculate_campaign_pricing_base(public.placement_type, integer)') IS NULL
     AND to_regprocedure('public.calculate_campaign_pricing(public.placement_type, integer)') IS NOT NULL
  THEN
    ALTER FUNCTION public.calculate_campaign_pricing(public.placement_type, integer)
      RENAME TO calculate_campaign_pricing_base;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_campaign_pricing(
  p_placement_type public.placement_type,
  p_days_count integer
)
RETURNS TABLE (
  daily_price numeric,
  total_price numeric,
  base_price numeric,
  traffic_multiplier numeric,
  demand_multiplier numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rate numeric;
BEGIN
  IF p_placement_type::text <> 'newsletter_sponsor' THEN
    RETURN QUERY
      SELECT b.daily_price::numeric, b.total_price::numeric, b.base_price::numeric,
             b.traffic_multiplier::numeric, b.demand_multiplier::numeric
        FROM public.calculate_campaign_pricing_base(p_placement_type, p_days_count) b;
    RETURN;
  END IF;

  SELECT rc.base_daily_rate INTO v_rate
    FROM public.ad_rate_card rc
   WHERE rc.placement_type = 'newsletter_sponsor' AND rc.is_active AND rc.base_daily_rate > 0;
  -- No invented fallback: a slot with no rate has no price.
  IF v_rate IS NULL THEN
    RAISE EXCEPTION 'newsletter_sponsor is not on sale' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY SELECT v_rate, round(v_rate * p_days_count, 2), v_rate, 1.00::numeric, 1.00::numeric;
END;
$$;

GRANT EXECUTE ON FUNCTION public.calculate_campaign_pricing(public.placement_type, integer)
  TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.calculate_campaign_pricing(public.placement_type, integer) IS
  'What a placement costs for N days. newsletter_sponsor is priced from ad_rate_card (one issue is one day) and raises 22023 while it has no active rate; every other placement is answered by calculate_campaign_pricing_base (LEAP-001).';

-- ---------------------------------------------------------------------------
-- 3. Who holds each issue. issue_date is the primary key, so two campaigns
--    cannot hold one issue whatever the application does.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.newsletter_sponsor_issues (
  issue_date date PRIMARY KEY CHECK (extract(isodow FROM issue_date) = 2),
  campaign_id uuid NOT NULL UNIQUE REFERENCES public.campaigns(id) ON DELETE CASCADE,
  held_until timestamptz NOT NULL,
  newsletter_campaign_id uuid REFERENCES public.newsletter_campaigns(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.newsletter_sponsor_issues IS
  'The campaign holding each weekly digest issue (Tuesdays, the assemble-weekly-digest cron). Written by claim_newsletter_sponsor_issue at checkout (LEAP-001).';
COMMENT ON COLUMN public.newsletter_sponsor_issues.newsletter_campaign_id IS
  'The digest the sponsor block went out in; NULL until it has.';

ALTER TABLE public.newsletter_sponsor_issues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.newsletter_sponsor_issues FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.newsletter_sponsor_issues TO authenticated;
GRANT ALL ON public.newsletter_sponsor_issues TO service_role;

DROP POLICY IF EXISTS "Admins read newsletter sponsor issues" ON public.newsletter_sponsor_issues;
CREATE POLICY "Admins read newsletter sponsor issues"
  ON public.newsletter_sponsor_issues
  FOR SELECT
  TO authenticated
  USING (coalesce(public.is_admin(), false));

-- Does this reservation still keep others out? Until held_until, always: the
-- Stripe session it was made for may still be payable, even if the campaign was
-- cancelled meanwhile. After that, unless the campaign went back to draft or
-- was cancelled or refunded. pending_payment keeps the date, because a bank
-- debit can settle days later; the webhook moves an expired checkout to draft.
CREATE OR REPLACE FUNCTION public.newsletter_sponsor_hold_blocks(
  p_campaign_id uuid,
  p_held_until timestamptz
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT p_held_until > now() OR EXISTS (
    SELECT 1 FROM public.campaigns c
     WHERE c.id = p_campaign_id
       AND c.status::text NOT IN ('draft', 'cancelled', 'refunded')
  );
$$;

CREATE OR REPLACE FUNCTION public.newsletter_sponsor_open_dates(p_limit integer DEFAULT 4)
RETURNS SETOF date
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT d::date
    FROM generate_series(
           (now() AT TIME ZONE 'America/Chicago')::date + coalesce(
             (SELECT rc.min_lead_time_days FROM public.ad_rate_card rc
               WHERE rc.placement_type = 'newsletter_sponsor'), 3),
           (now() AT TIME ZONE 'America/Chicago')::date + 364,
           interval '1 day') AS d
   WHERE extract(isodow FROM d) = 2
     AND NOT EXISTS (
           SELECT 1 FROM public.newsletter_sponsor_issues i
            WHERE i.issue_date = d::date
              AND public.newsletter_sponsor_hold_blocks(i.campaign_id, i.held_until)
         )
   ORDER BY d
   LIMIT greatest(1, least(p_limit, 52));
$$;

-- ---------------------------------------------------------------------------
-- 4. Reserve the campaign's issue. create-campaign-checkout calls this before
--    it opens a Stripe session, and opens none unless it answers ok.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_newsletter_sponsor_issue(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  c public.campaigns%ROWTYPE;
  v_date date;
  v_code text;
BEGIN
  SELECT * INTO c FROM public.campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF NOT FOUND OR c.status::text NOT IN ('draft', 'pending_payment') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_PAYABLE');
  END IF;
  v_date := c.start_date::date;

  IF NOT EXISTS (
    SELECT 1 FROM public.ad_rate_card rc
     WHERE rc.placement_type = 'newsletter_sponsor' AND rc.is_active AND rc.base_daily_rate > 0
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_ON_SALE');
  END IF;

  IF v_date IS NULL
     OR c.end_date::date IS DISTINCT FROM v_date
     OR extract(isodow FROM v_date) <> 2
     OR v_date <= (now() AT TIME ZONE 'America/Chicago')::date
  THEN
    v_code := 'NOT_AN_ISSUE_DATE';
  ELSE
    -- A draft whose date was changed gives up the one it held before.
    DELETE FROM public.newsletter_sponsor_issues
     WHERE campaign_id = p_campaign_id AND issue_date <> v_date;

    -- One statement, so two checkouts for one date cannot both succeed: the
    -- second waits on the first one's row and then finds it held.
    -- 45 minutes outlives the 30-minute Stripe session.
    INSERT INTO public.newsletter_sponsor_issues AS i (issue_date, campaign_id, held_until)
    VALUES (v_date, p_campaign_id, now() + interval '45 minutes')
    ON CONFLICT (issue_date) DO UPDATE
      SET campaign_id = EXCLUDED.campaign_id, held_until = EXCLUDED.held_until, created_at = now()
      WHERE i.campaign_id = EXCLUDED.campaign_id
         OR NOT public.newsletter_sponsor_hold_blocks(i.campaign_id, i.held_until);
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'issue_date', v_date);
    END IF;
    v_code := 'ISSUE_DATE_TAKEN';
  END IF;

  RETURN jsonb_build_object(
    'ok', false,
    'code', v_code,
    'next_open_dates', (SELECT coalesce(jsonb_agg(d), '[]'::jsonb)
                          FROM public.newsletter_sponsor_open_dates(4) AS d)
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. What assemble-weekly-digest reads: the holder of one issue and its newest
--    approved creative. No row when nobody holds the date.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.newsletter_sponsor_for_issue(p_issue_date date)
RETURNS TABLE (
  campaign_id uuid,
  campaign_status text,
  sent_in uuid,
  creative_id uuid,
  title text,
  description text,
  image_url text,
  link_url text,
  cta_text text
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT c.id, c.status::text, i.newsletter_campaign_id,
         cc.id, cc.title, cc.description, cc.image_url, cc.link_url, cc.cta_text
    FROM public.newsletter_sponsor_issues i
    JOIN public.campaigns c ON c.id = i.campaign_id
    LEFT JOIN LATERAL (
      SELECT x.* FROM public.campaign_creatives x
       WHERE x.campaign_id = c.id
         AND x.placement_type::text = 'newsletter_sponsor'
         AND x.is_approved IS TRUE
       ORDER BY x.reviewed_at DESC NULLS LAST, x.created_at DESC
       LIMIT 1
    ) cc ON true
   WHERE i.issue_date = p_issue_date;
$$;

-- Server only for now. The Advertise page will need newsletter_sponsor_open_dates.
REVOKE ALL ON FUNCTION public.newsletter_sponsor_hold_blocks(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsletter_sponsor_open_dates(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_newsletter_sponsor_issue(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.newsletter_sponsor_for_issue(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsletter_sponsor_hold_blocks(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsletter_sponsor_open_dates(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_newsletter_sponsor_issue(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.newsletter_sponsor_for_issue(date) TO service_role;

NOTIFY pgrst, 'reload schema';
