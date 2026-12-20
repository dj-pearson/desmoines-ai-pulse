-- WEB-SHARE-005: "Who's in?" polls on a shared event or trip plan.
--
-- Someone signed in creates a poll for an event or one of their trip plans
-- and shares its code. Friends open the link without an account and tap
-- In / Maybe / Out with a first name. Each vote is keyed on a random
-- voter_token the browser keeps in storage, so a friend changing their mind
-- updates their row instead of adding a second one.
--
-- Access model:
--   * share_polls and share_poll_votes have RLS on. The only table policies
--     are owner reads (a poll's owner can see the poll and its votes) and an
--     owner delete on the poll. anon has no table privilege at all; every
--     anonymous read and write goes through the SECURITY DEFINER RPCs below,
--     which validate input and never return voter_token.
--   * create_share_poll(text, uuid, text)          authenticated only.
--   * get_share_poll(text, text)                    anon + authenticated.
--   * cast_share_poll_vote(text, text, text, text)  anon + authenticated.
--     Upserts by (poll_id, voter_token), refuses an expired poll, and refuses
--     a new voter once the poll holds 200 votes.
--
-- voter_name is plain text. The RPCs strip control characters, collapse
-- whitespace, trim it and cap it at 40 characters; clients render it as text
-- (React escapes it), never as HTML. get_share_poll returns only the first
-- word of each name.
--
-- Errors the client branches on (message text, SQLSTATE):
--   share_poll_not_found   P0002   no poll with that code
--   share_poll_expired     P0001   expires_at has passed
--   share_poll_full        P0001   200 votes already, and this token is new
--   share_poll_invalid     22023   bad choice, token, name, title or target
--   share_poll_auth        42501   create_share_poll without a session
--   share_poll_rate        P0001   more than 50 polls by one owner in 24h
--
-- Additive only: two new tables and three new functions.

CREATE TABLE IF NOT EXISTS public.share_polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9]{8,32}$'),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('event', 'trip')),
  target_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days')
);

CREATE INDEX IF NOT EXISTS share_polls_owner_created_idx
  ON public.share_polls (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS share_polls_target_idx
  ON public.share_polls (target_type, target_id);

CREATE TABLE IF NOT EXISTS public.share_poll_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES public.share_polls(id) ON DELETE CASCADE,
  voter_name text NOT NULL CHECK (char_length(voter_name) BETWEEN 1 AND 40),
  voter_token text NOT NULL CHECK (char_length(voter_token) BETWEEN 16 AND 128),
  choice text NOT NULL CHECK (choice IN ('in', 'maybe', 'out')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT share_poll_votes_poll_token_key UNIQUE (poll_id, voter_token)
);

CREATE INDEX IF NOT EXISTS share_poll_votes_poll_created_idx
  ON public.share_poll_votes (poll_id, created_at);

ALTER TABLE public.share_polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.share_poll_votes ENABLE ROW LEVEL SECURITY;

-- No direct anon access. Supabase's default privileges grant anon on new
-- tables, so take it back explicitly.
REVOKE ALL ON public.share_polls FROM PUBLIC, anon;
REVOKE ALL ON public.share_poll_votes FROM PUBLIC, anon;
REVOKE ALL ON public.share_polls FROM authenticated;
REVOKE ALL ON public.share_poll_votes FROM authenticated;
GRANT SELECT, DELETE ON public.share_polls TO authenticated;
GRANT SELECT ON public.share_poll_votes TO authenticated;
GRANT ALL ON public.share_polls TO service_role;
GRANT ALL ON public.share_poll_votes TO service_role;

DROP POLICY IF EXISTS "Owners read their share polls" ON public.share_polls;
CREATE POLICY "Owners read their share polls"
  ON public.share_polls FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

DROP POLICY IF EXISTS "Owners delete their share polls" ON public.share_polls;
CREATE POLICY "Owners delete their share polls"
  ON public.share_polls FOR DELETE TO authenticated
  USING (owner_id = auth.uid());

DROP POLICY IF EXISTS "Owners read votes on their share polls" ON public.share_poll_votes;
CREATE POLICY "Owners read votes on their share polls"
  ON public.share_poll_votes FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.share_polls p
      WHERE p.id = share_poll_votes.poll_id AND p.owner_id = auth.uid()
    )
  );

-- Plain-text cleanup shared by the RPCs: drop C0/C1 control characters and
-- invisible format characters, collapse runs of whitespace, trim, cap.
CREATE OR REPLACE FUNCTION public.share_poll_clean_text(p_text text, p_max integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT left(
    btrim(
      regexp_replace(
        regexp_replace(
          coalesce(p_text, ''),
          '[\x00-\x1F\x7F-\x9F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]',
          '', 'g'
        ),
        '\s+', ' ', 'g'
      )
    ),
    p_max
  );
$$;

REVOKE ALL ON FUNCTION public.share_poll_clean_text(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.share_poll_clean_text(text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.create_share_poll(
  p_target_type text,
  p_target_id uuid,
  p_title text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_title text := public.share_poll_clean_text(p_title, 120);
  v_code text;
  v_found boolean;
  v_attempt integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'share_poll_auth' USING ERRCODE = '42501';
  END IF;

  IF p_target_type IS NULL OR p_target_type NOT IN ('event', 'trip') OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'share_poll_invalid' USING ERRCODE = '22023', DETAIL = 'target';
  END IF;

  IF v_title = '' THEN
    RAISE EXCEPTION 'share_poll_invalid' USING ERRCODE = '22023', DETAIL = 'title';
  END IF;

  -- The target must exist. A trip must belong to the caller, so nobody can
  -- open a poll whose title implies someone else's plan.
  IF p_target_type = 'event' THEN
    SELECT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_target_id) INTO v_found;
  ELSIF to_regclass('public.trip_plans') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.trip_plans t WHERE t.id = $1 AND t.user_id = $2)'
      INTO v_found USING p_target_id, v_uid;
  ELSE
    v_found := false;
  END IF;

  IF NOT coalesce(v_found, false) THEN
    RAISE EXCEPTION 'share_poll_invalid' USING ERRCODE = '22023', DETAIL = 'target';
  END IF;

  IF (
    SELECT count(*) FROM public.share_polls p
    WHERE p.owner_id = v_uid AND p.created_at > now() - interval '24 hours'
  ) >= 50 THEN
    RAISE EXCEPTION 'share_poll_rate' USING ERRCODE = 'P0001';
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    v_code := substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    BEGIN
      INSERT INTO public.share_polls (code, owner_id, target_type, target_id, title)
      VALUES (v_code, v_uid, p_target_type, p_target_id, v_title);
      RETURN v_code;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt >= 5 THEN
        RAISE;
      END IF;
    END;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.create_share_poll(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_share_poll(text, uuid, text) TO authenticated, service_role;

-- One row for a live code, none for an unknown one. Counts cover every vote;
-- the name lists hold first names, oldest vote first, at most 50 per choice.
-- p_voter_token is optional: when given, my_choice / my_name echo that
-- voter's own row so the page can show what they picked.
CREATE OR REPLACE FUNCTION public.get_share_poll(
  p_code text,
  p_voter_token text DEFAULT NULL
)
RETURNS TABLE (
  code text,
  title text,
  target_type text,
  target_id uuid,
  created_at timestamptz,
  expires_at timestamptz,
  is_expired boolean,
  in_count integer,
  maybe_count integer,
  out_count integer,
  in_names text[],
  maybe_names text[],
  out_names text[],
  my_choice text,
  my_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH poll AS (
    SELECT p.* FROM public.share_polls p WHERE p.code = lower(btrim(p_code))
  ),
  v AS (
    SELECT sv.choice, sv.voter_token, sv.voter_name,
           split_part(sv.voter_name, ' ', 1) AS first_name,
           row_number() OVER (PARTITION BY sv.choice ORDER BY sv.created_at, sv.id) AS rn
    FROM public.share_poll_votes sv
    JOIN poll ON poll.id = sv.poll_id
  )
  SELECT
    poll.code,
    poll.title,
    poll.target_type,
    poll.target_id,
    poll.created_at,
    poll.expires_at,
    poll.expires_at <= now(),
    (SELECT count(*) FROM v WHERE v.choice = 'in')::integer,
    (SELECT count(*) FROM v WHERE v.choice = 'maybe')::integer,
    (SELECT count(*) FROM v WHERE v.choice = 'out')::integer,
    coalesce((SELECT array_agg(v.first_name ORDER BY v.rn) FROM v WHERE v.choice = 'in' AND v.rn <= 50), '{}'),
    coalesce((SELECT array_agg(v.first_name ORDER BY v.rn) FROM v WHERE v.choice = 'maybe' AND v.rn <= 50), '{}'),
    coalesce((SELECT array_agg(v.first_name ORDER BY v.rn) FROM v WHERE v.choice = 'out' AND v.rn <= 50), '{}'),
    (SELECT v.choice FROM v WHERE p_voter_token IS NOT NULL AND v.voter_token = p_voter_token),
    (SELECT v.voter_name FROM v WHERE p_voter_token IS NOT NULL AND v.voter_token = p_voter_token)
  FROM poll;
$$;

REVOKE ALL ON FUNCTION public.get_share_poll(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_share_poll(text, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cast_share_poll_vote(
  p_code text,
  p_voter_token text,
  p_voter_name text,
  p_choice text
)
RETURNS TABLE (
  code text,
  title text,
  target_type text,
  target_id uuid,
  created_at timestamptz,
  expires_at timestamptz,
  is_expired boolean,
  in_count integer,
  maybe_count integer,
  out_count integer,
  in_names text[],
  maybe_names text[],
  out_names text[],
  my_choice text,
  my_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_poll public.share_polls%ROWTYPE;
  v_name text := public.share_poll_clean_text(p_voter_name, 40);
  v_token text := btrim(coalesce(p_voter_token, ''));
  v_choice text := lower(btrim(coalesce(p_choice, '')));
  v_exists boolean;
BEGIN
  IF v_choice NOT IN ('in', 'maybe', 'out') THEN
    RAISE EXCEPTION 'share_poll_invalid' USING ERRCODE = '22023', DETAIL = 'choice';
  END IF;
  IF v_token !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RAISE EXCEPTION 'share_poll_invalid' USING ERRCODE = '22023', DETAIL = 'voter_token';
  END IF;
  IF v_name = '' THEN
    RAISE EXCEPTION 'share_poll_invalid' USING ERRCODE = '22023', DETAIL = 'voter_name';
  END IF;

  -- Lock the poll row so two new voters cannot both pass the 200 check.
  SELECT p.* INTO v_poll
  FROM public.share_polls p
  WHERE p.code = lower(btrim(coalesce(p_code, '')))
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'share_poll_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_poll.expires_at <= now() THEN
    RAISE EXCEPTION 'share_poll_expired' USING ERRCODE = 'P0001';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.share_poll_votes sv
    WHERE sv.poll_id = v_poll.id AND sv.voter_token = v_token
  ) INTO v_exists;

  IF NOT v_exists AND (
    SELECT count(*) FROM public.share_poll_votes sv WHERE sv.poll_id = v_poll.id
  ) >= 200 THEN
    RAISE EXCEPTION 'share_poll_full' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.share_poll_votes AS sv (poll_id, voter_name, voter_token, choice)
  VALUES (v_poll.id, v_name, v_token, v_choice)
  ON CONFLICT ON CONSTRAINT share_poll_votes_poll_token_key DO UPDATE
    SET voter_name = EXCLUDED.voter_name,
        choice = EXCLUDED.choice,
        updated_at = now();

  RETURN QUERY SELECT * FROM public.get_share_poll(v_poll.code, v_token);
END;
$$;

REVOKE ALL ON FUNCTION public.cast_share_poll_vote(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cast_share_poll_vote(text, text, text, text) TO anon, authenticated, service_role;
