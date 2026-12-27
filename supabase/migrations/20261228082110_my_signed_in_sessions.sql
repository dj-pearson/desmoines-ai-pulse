-- The caller's own signed-in sessions, and a sign-out for one of them.
--
-- The profile page could say when you last signed in and could end every other
-- session at once. Someone worried about a stranger could not see which
-- devices were signed in. auth.sessions has the answer and is not exposed
-- through PostgREST, so these two functions read and delete the caller's own
-- rows and nobody else's. New functions, for the web and both apps.
--
-- NOT RETURNED: the IP address. It says little to the reader and is more
-- personal data in a response than the page needs.
--
-- WHAT DELETING DOES: auth.refresh_tokens rows cascade, so the device cannot
-- renew. The access token it already holds is a signed JWT and works until it
-- expires (an hour by default); the page says so.
--
-- Both refuse a session that still owes its two-step code (WEB-AUTH-013):
-- someone holding only the password should not see the owner's devices or sign
-- the owner out of them.

CREATE OR REPLACE FUNCTION public.list_my_sessions()
RETURNS TABLE (
  session_id     uuid,
  signed_in_at   timestamptz,
  last_active_at timestamptz,
  user_agent     text,
  is_current     boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  IF public.session_owes_second_step() THEN
    RAISE EXCEPTION 'second_step_required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id,
         s.created_at,
         -- refreshed_at is a timestamp without a zone, written in UTC. It is
         -- empty until the first renewal.
         COALESCE(s.refreshed_at AT TIME ZONE 'UTC', s.created_at),
         s.user_agent,
         COALESCE(s.id::text = auth.jwt() ->> 'session_id', false)
  FROM auth.sessions s
  WHERE s.user_id = auth.uid()
    AND (s.not_after IS NULL OR s.not_after > now())
  ORDER BY 5 DESC, 3 DESC
  LIMIT 100;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_my_session(p_session_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;
  IF public.session_owes_second_step() THEN
    RAISE EXCEPTION 'second_step_required' USING ERRCODE = '42501';
  END IF;
  -- Ending this session is what "Log out" is for; it clears the device too.
  IF p_session_id::text = auth.jwt() ->> 'session_id' THEN
    RAISE EXCEPTION 'current_session' USING ERRCODE = '22023';
  END IF;

  DELETE FROM auth.sessions s
  WHERE s.id = p_session_id AND s.user_id = auth.uid();
  -- False for a session that is already gone, and for one that is someone
  -- else's: the two are not told apart.
  RETURN FOUND;
END;
$$;

COMMENT ON FUNCTION public.list_my_sessions() IS
  'The caller''s own auth.sessions rows, current one first. No IP address.';
COMMENT ON FUNCTION public.revoke_my_session(uuid) IS
  'Ends one of the caller''s other sessions. False when it is not theirs or already gone.';

REVOKE ALL ON FUNCTION public.list_my_sessions() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revoke_my_session(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_sessions() TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_my_session(uuid) TO authenticated;
