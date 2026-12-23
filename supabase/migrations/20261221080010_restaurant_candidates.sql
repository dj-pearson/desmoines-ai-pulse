-- WEB-BE-088: a review queue for restaurants found by the weekly Places search.
--
-- The newest row in restaurants is from 2026-03-17: every insert path is an
-- admin button. restaurant-discovery searches the metro and writes what we
-- don't list here. Nothing on the public site reads this table and nothing
-- moves a row from it into restaurants yet.
--
-- google_place_id is UNIQUE, so a place is proposed once, whatever its status:
-- a rejected row stays and blocks the next proposal. restaurants itself gets
-- no unique index here, because ten place ids are on two rows each (production,
-- 2026-12-21) and it would fail to build.
--
-- BACKWARD COMPATIBILITY: additive. New table only.
CREATE TABLE IF NOT EXISTS public.restaurant_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_place_id text NOT NULL UNIQUE,
  name text NOT NULL,
  formatted_address text,
  latitude double precision,
  longitude double precision,
  primary_type text,
  types text[] NOT NULL DEFAULT '{}',
  same_name_restaurant_ids uuid[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON COLUMN public.restaurant_candidates.same_name_restaurant_ids IS
  'Restaurants with the same normalised name when this was found: another branch, or a row with no place id.';

CREATE INDEX IF NOT EXISTS restaurant_candidates_pending
  ON public.restaurant_candidates (created_at DESC)
  WHERE status = 'pending';

ALTER TABLE public.restaurant_candidates ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.restaurant_candidates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.restaurant_candidates TO authenticated;
GRANT ALL ON public.restaurant_candidates TO service_role;

-- Read only. Approving and rejecting each touch a second table, so they belong
-- in an admin RPC, not in an UPDATE from the browser.
DROP POLICY IF EXISTS "Admins read restaurant candidates" ON public.restaurant_candidates;
CREATE POLICY "Admins read restaurant candidates"
  ON public.restaurant_candidates
  FOR SELECT
  TO authenticated
  USING (coalesce(public.is_admin(), false));

NOTIFY pgrst, 'reload schema';
