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
--       false otherwise: a repeat, no key, a target that does not exist, or a
--       caller over its hourly cap. The token is stored as an md5, never raw.
--       A call with neither a user nor a token records nothing: without a key
--       there is no way to count it once.
--   get_share_count(p_target_type, p_target_id)
--       Callable by anon and authenticated; returns the row count, which is
--       the number of distinct person-days that shared the item.
--
-- ABUSE LIMITS. record_share is an anon SECURITY DEFINER write, so it carries
-- the same guards report_restaurant_closed (20261121000030) does:
--   * an event, restaurant or attraction target must be a uuid that exists in
--     its table, so junk ids cannot grow share_events or seed a count;
--   * at most 20 rows an hour per dedupe key, across all
--     targets;
--   * at most 20 rows an hour per source bucket, a salted sha256 of the
--     client IP alone (source_hash), so minting a fresh token per call does
--     not get round the per-key cap. The user agent is deliberately left out:
--     it is client-chosen, and hashing it in let one IP rotate token plus
--     User-Agent to get a fresh bucket per call and forge the "Shared N
--     times" badge. A shared IP (office NAT, campus) shares the 20.
-- Over a cap the call returns false and writes nothing; the share itself is
-- unaffected because the client records fire-and-forget. A script rotating
-- IPs can still add rows, 20 an hour per address; WEB-SHARE-008's admin view
-- reads source_hash, so a burst from one source is visible there. article,
-- playground and trip targets have no existence check (their ids are slugs
-- in several tables) and rely on the two caps.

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
  source_hash text NULL,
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

CREATE INDEX IF NOT EXISTS share_events_key_recent
  ON public.share_events (dedupe_key, created_at DESC);

CREATE INDEX IF NOT EXISTS share_events_source_recent
  ON public.share_events (source_hash, created_at DESC)
  WHERE source_hash IS NOT NULL;

COMMENT ON COLUMN public.share_events.source_hash IS
  'sha256 of salt|client IP, for the per-source hourly cap. Never the raw IP.';

CREATE TABLE IF NOT EXISTS public.share_event_salt (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  salt text NOT NULL DEFAULT encode(extensions.gen_random_bytes(16), 'hex')
);
INSERT INTO public.share_event_salt (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.share_event_salt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.share_event_salt FROM PUBLIC, anon, authenticated;
-- No policies: only record_share (SECURITY DEFINER) reads it.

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
  v_headers json;
  v_salt text;
  v_source text;
  v_hourly_cap constant integer := 20;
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

  -- A listing target must exist. Ids for these three are uuids; anything
  -- else cannot match, so it is refused before the cast.
  IF p_target_type IN ('event', 'restaurant', 'attraction') THEN
    IF p_target_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN false;
    END IF;
    IF p_target_type = 'event'
       AND NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_target_id::uuid) THEN
      RETURN false;
    ELSIF p_target_type = 'restaurant'
       AND NOT EXISTS (SELECT 1 FROM public.restaurants r WHERE r.id = p_target_id::uuid) THEN
      RETURN false;
    ELSIF p_target_type = 'attraction'
       AND NOT EXISTS (SELECT 1 FROM public.attractions a WHERE a.id = p_target_id::uuid) THEN
      RETURN false;
    END IF;
  END IF;

  BEGIN
    v_headers := current_setting('request.headers', true)::json;
  EXCEPTION WHEN OTHERS THEN
    v_headers := NULL;
  END;
  SELECT salt INTO v_salt FROM public.share_event_salt WHERE id;
  v_source := encode(
    extensions.digest(
      coalesce(v_salt, '') || '|' ||
      coalesce(v_headers ->> 'cf-connecting-ip', v_headers ->> 'x-forwarded-for', ''),
      'sha256'
    ),
    'hex'
  );

  IF (
    SELECT count(*) FROM public.share_events
     WHERE dedupe_key = v_key AND created_at > now() - interval '1 hour'
  ) >= v_hourly_cap THEN
    RETURN false;
  END IF;
  IF (
    SELECT count(*) FROM public.share_events
     WHERE source_hash = v_source AND created_at > now() - interval '1 hour'
  ) >= v_hourly_cap THEN
    RETURN false;
  END IF;

  INSERT INTO public.share_events (target_type, target_id, platform, user_id, dedupe_key, source_hash)
  VALUES (p_target_type, p_target_id, p_platform, v_uid, v_key, v_source)
  ON CONFLICT (target_type, target_id, dedupe_key, share_day) DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

COMMENT ON FUNCTION public.record_share(text, text, text, text) IS
  'WEB-SHARE-007: record one share of a target, at most once per person per target per America/Chicago day, 20 an hour per person and per source. Listing targets must exist. True when a row was written.';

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
