-- restaurant_ledger: what is announced, what opened and what closed, one row
-- per place, with the date, what the date means and where it came from.
--
-- /restaurants/new listed openings only. A closing was a status on a row that
-- every list leaves out, so nobody could ask what closed near them.
--
-- KIND, and what event_date means for it (date_basis says which):
--   announced  status announced / opening_soon, not overtaken, with a source.
--              'expected': event_date is the published date, still ahead of us.
--              'timeframe': no day was published; expected_timeframe has the
--              words ("Summer 2027") and event_date is null.
--   opened     'opening_date': the day on the listing.
--              'google_open': no opening day is known. event_date is the day
--              Google first listed the place as open with hours
--              (newly_opened_at, 20261121000120), so it opened by then.
--   closed     'google_closed' / 'marked_closed': event_date is the day the
--              closure was RECORDED (status_changed_at, 20261121000020), which
--              can be later than the last day of service. Print it that way.
--
-- LEFT OUT BECAUSE THE DATE IS NOT KNOWN: closed rows with no status_changed_at,
-- and 'places-backfill' ones, whose timestamp is the day of the backfill.
-- Also merged rows, announcements whose date or season has passed, and
-- announcements with no usable source. created_at is returned as listed_at, the
-- day the listing joined the site, and never dates an opening.
--
-- status_changed_by can hold 'person:<uuid>'. Only the basis derived from it is
-- returned.
--
-- restaurant_openings holds announcements the older scraper wrote. They have no
-- page here, so slug and restaurant_id are null, and a name that is already in
-- restaurants (hidden and merged rows included) is skipped. The table exists in
-- production but in no migration (20260711000003), so it is read only when it
-- is there.
--
-- NO AREA PARAMETER. Rows carry city, location, latitude and longitude, and each
-- client applies the area rule it already has. A copy of those boxes in SQL
-- would be a fourth. A year of this metro is well under the 500-row cap.
--
-- SECURITY INVOKER: restaurants is publicly readable, and whatever policy
-- restaurant_openings has keeps deciding who sees it.

-- The last day a published opening season can still be ahead of us, or null
-- when the text names no year. "Spring 2026" is over in July 2026, and an
-- announcement nobody confirmed must not sit in the list until December.
CREATE OR REPLACE FUNCTION public.restaurant_timeframe_end(p_timeframe text)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  WITH t AS (
    SELECT lower(coalesce(p_timeframe, '')) AS txt,
           -- "2026-2027" and "late 2026 or early 2027": the last year named.
           (SELECT max(m[1]::int) FROM regexp_matches(coalesce(p_timeframe, ''), '\m((?:19|20)\d{2})\M', 'g') AS m) AS y
  )
  SELECT CASE WHEN y IS NULL THEN NULL ELSE
    (make_date(y,
      CASE
        WHEN txt ~ '\m(dec|december|q4|fall|autumn|winter|holiday|holidays)\M' THEN 12
        WHEN txt ~ '\m(nov|november)\M' THEN 11
        WHEN txt ~ '\m(oct|october)\M' THEN 10
        WHEN txt ~ '\m(sep|sept|september|summer|q3|third quarter)\M' THEN 9
        WHEN txt ~ '\m(aug|august)\M' THEN 8
        WHEN txt ~ '\m(jul|july)\M' THEN 7
        WHEN txt ~ '\m(jun|june|spring|q2|second quarter)\M' THEN 6
        -- Not "may open in 2027".
        WHEN txt ~ '\mmay,? (19|20)\d{2}\M' THEN 5
        WHEN txt ~ '\m(apr|april)\M' THEN 4
        WHEN txt ~ '\m(mar|march|q1|first quarter)\M' THEN 3
        WHEN txt ~ '\m(feb|february)\M' THEN 2
        WHEN txt ~ '\m(jan|january)\M' THEN 1
        WHEN txt ~ '\mearly\M' THEN 4
        WHEN txt ~ '\mmid\M' THEN 8
        ELSE 12
      END, 1) + interval '1 month' - interval '1 day')::date
  END
  FROM t;
$$;

CREATE OR REPLACE FUNCTION public.restaurant_ledger(
  p_days integer DEFAULT 365,
  p_limit integer DEFAULT 500
)
RETURNS TABLE (
  entry_id text,
  kind text,
  restaurant_id uuid,
  slug text,
  name text,
  cuisine text,
  city text,
  location text,
  latitude double precision,
  longitude double precision,
  event_date date,
  expected_timeframe text,
  date_basis text,
  listed_at timestamptz,
  source_url text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
-- The OUT columns share names with the ones selected below.
#variable_conflict use_column
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_since date := (now() AT TIME ZONE 'America/Chicago')::date - least(greatest(coalesce(p_days, 365), 1), 730);
  v_scraped jsonb := '[]'::jsonb;
BEGIN
  IF to_regclass('public.restaurant_openings') IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(to_jsonb(o)), '[]'::jsonb) INTO v_scraped FROM public.restaurant_openings o;
  END IF;

  RETURN QUERY
  WITH places AS (
    SELECT
      r.id::text AS entry_id,
      r.id AS restaurant_id,
      r.slug::text AS slug,
      r.name::text AS name,
      r.cuisine::text AS cuisine,
      r.city::text AS city,
      r.location::text AS location,
      r.latitude::double precision AS latitude,
      r.longitude::double precision AS longitude,
      lower(coalesce(r.status, '')) AS status,
      r.opening_date::date AS opening_date,
      nullif(btrim(r.opening_timeframe), '') AS timeframe,
      (r.newly_opened_at AT TIME ZONE 'America/Chicago')::date AS seen_open,
      (r.status_changed_at AT TIME ZONE 'America/Chicago')::date AS changed_on,
      r.status_changed_by AS changed_by,
      r.created_at AS listed_at,
      r.source_url::text AS source_url,
      CASE WHEN r.google_place_id IS NOT NULL
        THEN 'https://www.google.com/maps/place/?q=place_id:' || r.google_place_id
      END AS google_url
    FROM public.restaurants r
    WHERE r.is_merged IS NOT TRUE
    UNION ALL
    (SELECT DISTINCT ON (lower(btrim(s.name)))
      'opening-' || s.id, NULL, NULL, s.name, s.cuisine, NULL, s.location, NULL, NULL,
      lower(coalesce(s.status, 'announced')),
      CASE WHEN s.opening_date ~ '^\d{4}-\d{2}-\d{2}' THEN left(s.opening_date, 10)::date END,
      nullif(btrim(s.opening_timeframe), ''),
      NULL, NULL, NULL, s.created_at, s.source_url, NULL
    FROM jsonb_to_recordset(v_scraped) AS s(
      id text, name text, cuisine text, location text, status text, opening_date text,
      opening_timeframe text, created_at timestamptz, source_url text
    )
    WHERE btrim(coalesce(s.name, '')) <> ''
      -- Closed is only ever read from restaurants, where it has a date.
      AND lower(coalesce(s.status, '')) <> 'closed'
      AND NOT EXISTS (SELECT 1 FROM public.restaurants r WHERE lower(btrim(r.name)) = lower(btrim(s.name)))
    ORDER BY lower(btrim(s.name)), s.created_at DESC NULLS LAST)
  ),
  sourced AS (
    SELECT p.*,
      -- A page someone can read. The pipeline stored a search-results URL on
      -- some rows (hasOpeningSource, src/lib/newRestaurants.ts).
      CASE WHEN btrim(p.source_url) ~* '^https?://' AND p.source_url !~* '[?&]q=|/search\M'
        THEN btrim(p.source_url) END AS page_url
    FROM places p
  ),
  entries AS (
    SELECT p.*, 'announced' AS kind, p.opening_date AS event_date, 'expected' AS date_basis, p.page_url AS source
    FROM sourced p
    WHERE p.status IN ('announced', 'opening_soon') AND p.opening_date > v_today AND p.page_url IS NOT NULL
    UNION ALL
    SELECT p.*, 'announced', NULL::date, 'timeframe', p.page_url
    FROM sourced p
    WHERE p.status IN ('announced', 'opening_soon') AND p.opening_date IS NULL AND p.page_url IS NOT NULL
      AND public.restaurant_timeframe_end(p.timeframe) >= v_today
    UNION ALL
    SELECT p.*, 'opened', p.opening_date, 'opening_date', p.page_url
    FROM sourced p
    WHERE p.status NOT IN ('announced', 'opening_soon', 'closed')
      AND p.opening_date BETWEEN v_since AND v_today
      -- A listing with no page here has to say where it came from.
      AND (p.restaurant_id IS NOT NULL OR p.page_url IS NOT NULL)
    UNION ALL
    SELECT p.*, 'opened', p.seen_open, 'google_open', p.google_url
    FROM sourced p
    WHERE p.status NOT IN ('announced', 'opening_soon', 'closed')
      AND (p.opening_date IS NULL OR p.opening_date > v_today)
      AND p.seen_open BETWEEN v_since AND v_today
    UNION ALL
    SELECT p.*, 'closed', p.changed_on,
      CASE WHEN p.changed_by = 'places' THEN 'google_closed' ELSE 'marked_closed' END,
      CASE WHEN p.changed_by = 'places' THEN p.google_url END
    FROM sourced p
    WHERE p.status = 'closed'
      AND p.changed_by IS DISTINCT FROM 'places-backfill'
      AND p.changed_on BETWEEN v_since AND v_today
  )
  SELECT e.entry_id, e.kind, e.restaurant_id, e.slug, e.name, e.cuisine, e.city, e.location, e.latitude, e.longitude,
         e.event_date,
         CASE WHEN e.date_basis = 'timeframe' THEN e.timeframe END,
         e.date_basis, e.listed_at, e.source
  FROM entries e
  -- What happened, newest first; then what is coming, soonest first.
  ORDER BY (e.kind = 'announced'),
           CASE WHEN e.kind <> 'announced' THEN e.event_date END DESC,
           e.event_date ASC NULLS LAST,
           e.name, e.entry_id
  LIMIT least(greatest(coalesce(p_limit, 500), 1), 500);
END
$$;

REVOKE ALL ON FUNCTION public.restaurant_timeframe_end(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.restaurant_ledger(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restaurant_timeframe_end(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.restaurant_ledger(integer, integer) TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.restaurant_ledger(integer, integer) IS
  'Announced, opened and closed places, one row each. date_basis says what '
  'event_date means: expected, timeframe (null date), opening_date, google_open '
  '(opened by), google_closed and marked_closed (recorded on). p_days 1-730 looks '
  'back over opened and closed; at most p_limit (1-500) rows.';
