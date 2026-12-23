-- LEAP-003, slice 1: an approved venue organizer's submission publishes
-- without the anonymous queue, for that venue only.
--
-- THE LINK IS A VENUE CLAIM. business_claims already ties an account to a
-- known_venues row, with an admin queue, a revoke path and claimant email
-- (WEB-ADS-009, WEB-ADS-047), so there is no second table of organizers here.
--
-- ADMIN APPROVAL IS method = 'admin', NOT JUST status = 'verified'. claim_listing
-- verifies on the spot when the claimant's email domain matches the venue's
-- website, which is enough to fix a phone number but says nothing about who may
-- put events on the site: everyone with an address at that domain passes it.
-- review_business_claim(id, true) is what sets method = 'admin', on a pending
-- claim or on one the domain already verified. Revoking the claim ends it.
--
-- WHAT THIS FUNCTION DECIDES. triage-event-submission runs the checks (date,
-- quality floor, content safety) and then asks here. NULL means "not a direct
-- publish", and the caller carries on exactly as it does for everyone else:
--   - the submission is no longer pending, or changed after it was checked.
--     p_checked_updated_at is the row the checks read; an organizer can edit a
--     pending submission during the seconds the safety check takes, and what
--     was not checked must not publish here
--   - its venue does not match a known venue
--   - the submitter has no admin-approved claim on that venue
-- Otherwise publish_submission does the publishing, so the field mapping stays
-- in one place.
--
-- THE PLACE COMES FROM THE VENUE RECORD, not the form. A matching venue name
-- over somebody else's street address would be a listing for another venue, so
-- address, location and the pin are the known venue's. The venue name is left
-- as typed: it can be a current name the record only holds as an alias.
--
-- Service role only, like the automatic path it serves. Additive: one new
-- function, no existing signature, policy or column changes.

CREATE OR REPLACE FUNCTION public.publish_organizer_submission(
  p_submission_id uuid,
  p_checked_updated_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s public.user_submitted_events%ROWTYPE;
  v_venue public.known_venues%ROWTYPE;
  v_event_id uuid;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'publish_organizer_submission: not authorized' USING ERRCODE = '42501';
  END IF;

  -- Locked, so an edit cannot land between this check and the publish.
  SELECT * INTO s FROM public.user_submitted_events WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'publish_organizer_submission: submission % not found', p_submission_id;
  END IF;
  IF s.status IS DISTINCT FROM 'pending' OR s.updated_at IS DISTINCT FROM p_checked_updated_at THEN
    RETURN NULL;
  END IF;

  SELECT kv.* INTO v_venue
    FROM public.known_venues kv
   WHERE kv.id = public.find_matching_venue(s.venue);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.business_claims c
     WHERE c.listing_type = 'venue'
       AND c.listing_id = v_venue.id
       AND c.user_id = s.user_id
       AND c.status = 'verified'
       AND c.method = 'admin'
  ) THEN
    RETURN NULL;
  END IF;

  v_event_id := public.publish_submission(p_submission_id);

  UPDATE public.events e
     SET address = coalesce(nullif(btrim(v_venue.address), ''), e.address),
         location = CASE
           WHEN nullif(btrim(v_venue.address), '') IS NULL THEN e.location
           ELSE concat_ws(', ', btrim(v_venue.address), nullif(btrim(v_venue.city), ''), nullif(btrim(v_venue.state), ''))
         END,
         -- As a pair or not at all.
         latitude = CASE WHEN v_venue.latitude IS NULL OR v_venue.longitude IS NULL THEN e.latitude ELSE v_venue.latitude END,
         longitude = CASE WHEN v_venue.latitude IS NULL OR v_venue.longitude IS NULL THEN e.longitude ELSE v_venue.longitude END
   WHERE e.id = v_event_id;

  RETURN v_event_id;
END;
$$;

COMMENT ON FUNCTION public.publish_organizer_submission(uuid, timestamptz) IS
  'LEAP-003: publish a checked submission whose submitter holds an admin-approved venue claim (business_claims.method = admin) on the venue it names. Returns the events id, or NULL when it does not qualify. service_role only.';

REVOKE ALL ON FUNCTION public.publish_organizer_submission(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_organizer_submission(uuid, timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
