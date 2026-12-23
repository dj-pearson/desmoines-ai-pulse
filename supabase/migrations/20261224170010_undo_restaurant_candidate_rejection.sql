-- WEB-BE-088: take back a rejection made in the discovery queue.
--
-- undo_restaurant_candidate_rejection(p_candidate_id)
--   Sets a rejected candidate back to pending and removes the
--   restaurant_blacklist row that rejection wrote, and only that one. The
--   reject RPC writes both rows in one transaction, so blocked_at equals
--   reviewed_at; a block someone added separately has another time and stays.
--   still_blocked in the result says one of those is left, because approving
--   the candidate would then be refused.
--
-- BACKWARD COMPATIBILITY: additive. One new function. Needs 20261222150010.

CREATE OR REPLACE FUNCTION public.undo_restaurant_candidate_rejection(p_candidate_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_candidate public.restaurant_candidates%ROWTYPE;
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Admins only' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_candidate FROM public.restaurant_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown candidate' USING ERRCODE = '22023';
  END IF;
  IF v_candidate.status <> 'rejected' THEN
    RAISE EXCEPTION 'Not rejected, it is %', v_candidate.status USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.restaurant_blacklist
   WHERE google_place_id = v_candidate.google_place_id
     AND blocked_at = v_candidate.reviewed_at;

  UPDATE public.restaurant_candidates
     SET status = 'pending', reviewed_at = NULL, reviewed_by = NULL, updated_at = now()
   WHERE id = p_candidate_id;

  RETURN jsonb_build_object('still_blocked', EXISTS (
    SELECT 1 FROM public.restaurant_blacklist b
     WHERE b.google_place_id = v_candidate.google_place_id
       AND (b.expires_at IS NULL OR b.expires_at > now())
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.undo_restaurant_candidate_rejection(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.undo_restaurant_candidate_rejection(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
