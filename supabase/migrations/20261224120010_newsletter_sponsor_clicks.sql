-- LEAP-001 slice 3: where a click on the weekly digest's sponsor link goes, and
-- which issue it came from.
--
-- Needs 20261221180011. Read by GET track-ad-event?sponsor=<campaign id>, which
-- the digest's sponsor block links to. Until this is applied that link lands on
-- the home page and counts nothing; no sponsor can have run before 20261221180011.
--
-- BACKWARD COMPATIBILITY: additive. One nullable column and one new function.

ALTER TABLE public.ad_clicks
  ADD COLUMN IF NOT EXISTS newsletter_campaign_id uuid
    REFERENCES public.newsletter_campaigns(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.ad_clicks.newsletter_campaign_id IS
  'The digest issue a sponsor click came from (LEAP-001). NULL for clicks on site ads, and for a digest that was never marked as sent.';

-- Keeps ON DELETE SET NULL from scanning every click.
CREATE INDEX IF NOT EXISTS ad_clicks_newsletter_campaign_id_idx
  ON public.ad_clicks (newsletter_campaign_id)
  WHERE newsletter_campaign_id IS NOT NULL;

-- The approved creative that holds an issue, chosen the same way as in
-- newsletter_sponsor_for_issue. No row means there is nowhere to send the
-- reader: never sold, never approved, or edited since and back in review. An
-- issue that already went out keeps its link whatever happens to the campaign.
--
-- click_date is the Central day, but not before the issue date: a digest sent
-- on a Monday is Tuesday's issue, and the campaign's window starts on Tuesday.
CREATE OR REPLACE FUNCTION public.newsletter_sponsor_click_target(p_campaign_id uuid)
RETURNS TABLE (
  creative_id uuid,
  link_url text,
  newsletter_campaign_id uuid,
  click_date date
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT cc.id, cc.link_url, i.newsletter_campaign_id,
         greatest(i.issue_date, (now() AT TIME ZONE 'America/Chicago')::date)
    FROM public.newsletter_sponsor_issues i
    JOIN public.campaigns c ON c.id = i.campaign_id
    JOIN LATERAL (
      SELECT x.id, x.link_url FROM public.campaign_creatives x
       WHERE x.campaign_id = c.id
         AND x.placement_type::text = 'newsletter_sponsor'
         AND x.is_approved IS TRUE
       ORDER BY x.reviewed_at DESC NULLS LAST, x.created_at DESC
       LIMIT 1
    ) cc ON true
   WHERE i.campaign_id = p_campaign_id
     AND (i.newsletter_campaign_id IS NOT NULL
          OR c.status::text IN ('pending_creative', 'pending_review', 'active', 'completed'));
$$;

COMMENT ON FUNCTION public.newsletter_sponsor_click_target(uuid) IS
  'Where a digest sponsor link goes and how its click is recorded (LEAP-001). Service role only.';

REVOKE ALL ON FUNCTION public.newsletter_sponsor_click_target(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.newsletter_sponsor_click_target(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
