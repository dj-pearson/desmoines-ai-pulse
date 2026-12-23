-- WEB-BE-088: an admin approves or rejects what restaurant-discovery queued.
--
-- approve_restaurant_candidate(p_candidate_id)
--   Adds the place to restaurants and marks the candidate approved. A place id
--   that already has a listing (added through the old Places tool since the
--   sweep, or merged into another row) gets no second one: the candidate is
--   tied to the listing and the result says 'already_listed'. The caller runs
--   enrichment; this function makes no network call.
-- reject_restaurant_candidate(p_candidate_id, p_reason_category, p_note)
--   Marks the candidate rejected and puts the place on restaurant_blacklist.
--
-- THE NAME ON THE BLACKLIST. Every ingest path refuses an exact name match as
-- well as a place id match (_shared/restaurantDoNotIngest.ts), so storing the
-- bare name blocks every branch, and stops the opening scraper updating a
-- listing we keep. That is right for a chain, a non-restaurant or spam. For the
-- other reasons the address is added to the name, which leaves the place id as
-- the only thing that matches.
--
-- BACKWARD COMPATIBILITY: additive. Three nullable columns on a table only
-- restaurant-discovery writes, and two new functions.

ALTER TABLE public.restaurant_candidates ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE public.restaurant_candidates
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.restaurant_candidates
  ADD COLUMN IF NOT EXISTS restaurant_id uuid REFERENCES public.restaurants(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.restaurant_candidates.restaurant_id IS
  'The listing an approved candidate became, or the one that already had its place id.';

CREATE OR REPLACE FUNCTION public.approve_restaurant_candidate(p_candidate_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
AS $$
DECLARE
  v_candidate public.restaurant_candidates%ROWTYPE;
  v_restaurant_id uuid;
  v_hidden_at timestamptz;
  v_outcome text := 'already_listed';
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Admins only' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_candidate FROM public.restaurant_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown candidate' USING ERRCODE = '22023';
  END IF;
  IF v_candidate.status <> 'pending' THEN
    RAISE EXCEPTION 'Already %', v_candidate.status USING ERRCODE = '22023';
  END IF;

  -- restaurants.google_place_id has no unique index yet, so nothing but this
  -- lock stops another writer adding the place between the check and the
  -- insert. It waits for writes in progress, blocks no reader, and is held for
  -- one insert. Drop it when the index exists; the handler below takes over.
  LOCK TABLE public.restaurants IN SHARE ROW EXCLUSIVE MODE;

  SELECT coalesce(r.merged_into, r.id), r.hidden_at INTO v_restaurant_id, v_hidden_at
    FROM public.restaurants r
   WHERE r.google_place_id = v_candidate.google_place_id
   ORDER BY r.is_merged, r.created_at
   LIMIT 1;

  IF v_hidden_at IS NOT NULL THEN
    RAISE EXCEPTION 'An admin hid this listing. Unhide it instead, or reject this candidate' USING ERRCODE = '22023';
  END IF;

  IF v_restaurant_id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.restaurant_blacklist b
       WHERE b.google_place_id = v_candidate.google_place_id
         AND (b.expires_at IS NULL OR b.expires_at > now())
    ) THEN
      RAISE EXCEPTION 'This place is on the do-not-add list. Remove it there first, or reject this candidate'
        USING ERRCODE = '22023';
    END IF;

    BEGIN
      -- Only what Google said, as the Places tool's own insert does. Cuisine,
      -- phone, hours and rating come from enrichment.
      INSERT INTO public.restaurants
        (name, location, city, latitude, longitude, google_place_id, status, is_featured)
      VALUES (
        v_candidate.name,
        v_candidate.formatted_address,
        -- "..., Ankeny, IA 50023, USA". Null when the address has another shape.
        (regexp_match(v_candidate.formatted_address, ',\s*([^,0-9]+),\s*[A-Z]{2}(\s+[0-9-]+)?(,\s*USA)?\s*$'))[1],
        v_candidate.latitude,
        v_candidate.longitude,
        v_candidate.google_place_id,
        'open',
        false
      )
      RETURNING id INTO v_restaurant_id;
      v_outcome := 'added';
    EXCEPTION WHEN unique_violation THEN
      SELECT coalesce(r.merged_into, r.id) INTO v_restaurant_id
        FROM public.restaurants r
       WHERE r.google_place_id = v_candidate.google_place_id
       ORDER BY r.is_merged, r.created_at
       LIMIT 1;
      -- Some other unique column: not this place, so not ours to explain away.
      IF v_restaurant_id IS NULL THEN
        RAISE;
      END IF;
    END;
  END IF;

  UPDATE public.restaurant_candidates
     SET status = 'approved', restaurant_id = v_restaurant_id,
         reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
   WHERE id = p_candidate_id;

  RETURN jsonb_build_object('outcome', v_outcome, 'restaurant_id', v_restaurant_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_restaurant_candidate(
  p_candidate_id uuid,
  p_reason_category text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_candidate public.restaurant_candidates%ROWTYPE;
  v_note text := left(nullif(btrim(coalesce(p_note, '')), ''), 500);
  v_blocks_name boolean := coalesce(p_reason_category IN ('not_restaurant', 'chain', 'spam'), false);
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Admins only' USING ERRCODE = '42501';
  END IF;
  IF p_reason_category IS NULL OR p_reason_category NOT IN
    ('not_restaurant', 'chain', 'spam', 'duplicate', 'out_of_scope', 'closed_permanent', 'other') THEN
    RAISE EXCEPTION 'Unknown reason' USING ERRCODE = '22023';
  END IF;
  IF p_reason_category = 'other' AND v_note IS NULL THEN
    RAISE EXCEPTION 'Say why it is rejected' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_candidate FROM public.restaurant_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown candidate' USING ERRCODE = '22023';
  END IF;
  IF v_candidate.status <> 'pending' THEN
    RAISE EXCEPTION 'Already %', v_candidate.status USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.restaurant_blacklist
    (google_place_id, restaurant_name, reason, reason_category, formatted_address, blocked_by)
  VALUES (
    v_candidate.google_place_id,
    CASE WHEN v_blocks_name THEN v_candidate.name
         ELSE v_candidate.name || ' (' || coalesce(v_candidate.formatted_address, 'this location only') || ')' END,
    coalesce(v_note, 'Rejected in the discovery queue'),
    p_reason_category,
    v_candidate.formatted_address,
    auth.uid()
  );

  UPDATE public.restaurant_candidates
     SET status = 'rejected', reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
   WHERE id = p_candidate_id;

  RETURN jsonb_build_object('rejected', true, 'blocks_name', v_blocks_name);
END;
$$;

REVOKE ALL ON FUNCTION public.approve_restaurant_candidate(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reject_restaurant_candidate(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_restaurant_candidate(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reject_restaurant_candidate(uuid, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
