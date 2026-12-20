-- WEB-SHARE-007: record shares server-side so an item can say "Shared N
-- times" and the owner has a count.
--
-- WHAT THIS ADDS
--   share_events
--       One row per (target, person, day). Written only by record_share (no
--       INSERT policy, no table grant to anon or authenticated); read only by
--       an admin (SELECT policy on is_admin()).
--   record_share(p_target_type, p_target_id, p_platform, p_client_token)
--       Callable by anon and authenticated. The dedupe key is the signed-in
--       user's id, else the client token the browser keeps
--       (src/lib/shareTracking.ts), so one person pressing every button on
--       one item in one day counts once. Returns true when a row was written,
--       false when it was a repeat or carried no key. The token is stored as
--       an md5, never raw. A call with neither a user nor a token records
--       nothing: without a key there is no way to count it once.
--   get_share_count(p_target_type, p_target_id)
--       Callable by anon and authenticated; returns the row count, which is
--       the number of distinct person-days that shared the item.
--
-- LIMITS. A client that mints a fresh token per call can still inflate a
-- count; the dedupe stops a person spamming the button, not a script. The
-- page only shows the figure at 5 or more, and WEB-SHARE-008's admin view
-- reads the rows, so a burst from one source is visible there.
--
-- BACKWARD COMPATIBILITY. Additive: one new table and two new functions. No
-- existing object changes.

CREATE TABLE IF NOT EXISTS public.share_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type text NOT NULL
    CHECK (target_type IN ('event', 'restaurant', 'attraction', 'article', 'playground', 'trip')),
  target_id text NOT NULL CHECK (char_length(target_id) BETWEEN 1 AND 128),
  platform text NOT NULL
    CHECK (platform IN ('facebook', 'x', 'linkedin', 'whatsapp', 'email', 'sms', 'copy', 'native')),
  user_id uuid NULL,
  dedupe_key text NOT NULL,
  share_day date NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Chicago')::date),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.share_events IS
  'WEB-SHARE-007: one row per (target, person, day) a share button was used. Written by record_share only; admin read.';
COMMENT ON COLUMN public.share_events.dedupe_key IS
  'u:<auth uid> for a signed-in sharer, else t:<md5 of the browser share token>. Never the raw token.';

CREATE UNIQUE INDEX IF NOT EXISTS share_events_once_per_day
  ON public.share_events (target_type, target_id, dedupe_key, share_day);

CREATE INDEX IF NOT EXISTS share_events_created_at
  ON public.share_events (created_at DESC);

ALTER TABLE public.share_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.share_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.share_events TO authenticated;
GRANT ALL ON public.share_events TO service_role;

DROP POLICY IF EXISTS "Admins read share events" ON public.share_events;
CREATE POLICY "Admins read share events"
  ON public.share_events
  FOR SELECT
  TO authenticated
  USING (coalesce(public.is_admin(), false));

CREATE OR REPLACE FUNCTION public.record_share(
  p_target_type text,
  p_target_id text,
  p_platform text,
  p_client_token text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_token text := nullif(btrim(coalesce(p_client_token, '')), '');
  v_key text;
  v_rows integer;
BEGIN
  IF p_target_type IS NULL
     OR p_target_type NOT IN ('event', 'restaurant', 'attraction', 'article', 'playground', 'trip') THEN
    RAISE EXCEPTION 'record_share: unknown target_type %', p_target_type USING ERRCODE = '22023';
  END IF;
  IF p_target_id IS NULL OR char_length(p_target_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'record_share: target_id must be 1-128 characters' USING ERRCODE = '22023';
  END IF;
  IF p_platform IS NULL
     OR p_platform NOT IN ('facebook', 'x', 'linkedin', 'whatsapp', 'email', 'sms', 'copy', 'native') THEN
    RAISE EXCEPTION 'record_share: unknown platform %', p_platform USING ERRCODE = '22023';
  END IF;

  IF v_uid IS NOT NULL THEN
    v_key := 'u:' || v_uid::text;
  ELSIF v_token IS NOT NULL AND char_length(v_token) <= 128 THEN
    v_key := 't:' || md5(v_token);
  ELSE
    RETURN false;
  END IF;

  INSERT INTO public.share_events (target_type, target_id, platform, user_id, dedupe_key)
  VALUES (p_target_type, p_target_id, p_platform, v_uid, v_key)
  ON CONFLICT (target_type, target_id, dedupe_key, share_day) DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

COMMENT ON FUNCTION public.record_share(text, text, text, text) IS
  'WEB-SHARE-007: record one share of a target, at most once per person per target per America/Chicago day. True when a row was written.';

CREATE OR REPLACE FUNCTION public.get_share_count(
  p_target_type text,
  p_target_id text
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT count(*)::integer
    FROM public.share_events
   WHERE target_type = p_target_type
     AND target_id = p_target_id;
$$;

COMMENT ON FUNCTION public.get_share_count(text, text) IS
  'WEB-SHARE-007: how many person-days shared a target. Public; the detail page shows it from 5 up.';

REVOKE ALL ON FUNCTION public.record_share(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_share_count(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_share(text, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_share_count(text, text) TO anon, authenticated, service_role;
