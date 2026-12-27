-- The end time an organizer enters reaches events.end_date.
--
-- WHY. publish_submission (20261108000102) wrote the end to event_end_local and
-- event_end_utc and never to end_date, which is the only end the readers use:
-- the /events hub's notOverFilter, src/lib/eventTiming.ts, the calendar file and
-- both apps. A submitted 10 AM to 6 PM fair left /events two hours after it
-- started. The end was also built on the start day, so 9 PM to 1 AM ended
-- twenty hours before it began.
--
-- WHAT. publish_submission is re-created from 20261108000102 unchanged except:
--   - the end moves to the next day when it is not after a given start time;
--   - end_date is written on insert and on re-approval, null when the organizer
--     gave no end, so taking the end time off a submission takes it off the
--     listing.
-- Same signature, return type, REVOKEs and GRANTs.
--
-- Then rows this function already published get the same correction. Only rows
-- with a submission_id, an end and no end_date are touched, so a second run
-- finds nothing.
--
-- ADDITIVE. No column, argument or return shape changes.

DO $$
DECLARE
  v_type text;
BEGIN
  SELECT format_type(a.atttypid, a.atttypmod) INTO v_type
  FROM pg_attribute a
  WHERE a.attrelid = 'public.events'::regclass
    AND a.attname = 'end_date'
    AND NOT a.attisdropped;
  IF v_type IS DISTINCT FROM 'timestamp with time zone' THEN
    RAISE EXCEPTION 'events.end_date is %, not timestamp with time zone. publish_submission would store the wrong instant; fix the column before applying this.',
      coalesce(v_type, 'missing');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_submission(
  p_submission_id uuid,
  p_admin_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  s public.user_submitted_events%ROWTYPE;
  v_local_date date;
  v_start_local timestamp;
  v_end_local timestamp;
  v_event_id uuid;
BEGIN
  -- An admin, or the service role (the AI path in triage-event-submission,
  -- which has no auth.uid()). Nobody else, including the submitter: approving
  -- your own event is the whole thing this queue exists to prevent.
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR public.is_admin()) THEN
    RAISE EXCEPTION 'publish_submission: not authorized';
  END IF;

  SELECT * INTO s FROM public.user_submitted_events WHERE id = p_submission_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'publish_submission: submission % not found', p_submission_id;
  END IF;

  -- events.title, events.date, events.location and events.category are NOT
  -- NULL. Refusing here names the field; letting the INSERT refuse would
  -- surface as a constraint violation an admin cannot act on.
  IF coalesce(btrim(s.title), '') = '' THEN
    RAISE EXCEPTION 'publish_submission: submission % has no title', p_submission_id;
  END IF;
  IF s.date IS NULL THEN
    RAISE EXCEPTION 'publish_submission: submission % has no date', p_submission_id;
  END IF;

  -- The Central calendar day the organizer picked. s.date is timestamptz, and
  -- its ::text is "2026-10-01 05:00:00+00", which cannot take a time appended.
  v_local_date := (s.date AT TIME ZONE 'America/Chicago')::date;

  v_start_local := (v_local_date::text || ' ' || coalesce(nullif(s.start_time::text, ''), '19:31:58'))::timestamp;
  v_end_local := CASE
    WHEN coalesce(nullif(s.end_time::text, ''), '') = '' THEN NULL
    ELSE (v_local_date::text || ' ' || s.end_time::text)::timestamp
  END;
  -- 9 PM to 1 AM ends the next day. Without a start time there is nothing to
  -- compare with (v_start_local is the no-time marker), so the end stays on
  -- the picked day.
  IF coalesce(nullif(s.start_time::text, ''), '') <> '' AND v_end_local <= v_start_local THEN
    v_end_local := v_end_local + interval '1 day';
  END IF;

  INSERT INTO public.events (
    title, date, location, category, venue,
    original_description, price, image_url, source_url, source,
    event_start_local, event_start_utc, event_timezone,
    event_end_local, event_end_utc, end_date,
    address, contact_email, contact_phone, tags,
    submission_id, submitted_by
  )
  VALUES (
    s.title,
    -- The start instant, as every ingest path writes it (WEB-FEAT-083).
    -- Was s.date: the organizer's browser midnight on the picked day.
    v_start_local AT TIME ZONE 'America/Chicago',
    coalesce(nullif(btrim(s.location), ''), nullif(btrim(s.venue), ''), 'Des Moines, IA'),
    coalesce(nullif(btrim(s.category), ''), 'Community'),
    s.venue,
    s.description,
    s.price,
    s.image_url,
    s.website_url,
    'user_submission',
    v_start_local,
    v_start_local AT TIME ZONE 'America/Chicago',
    'America/Chicago',
    v_end_local,
    CASE WHEN v_end_local IS NULL THEN NULL ELSE v_end_local AT TIME ZONE 'America/Chicago' END,
    -- What every reader uses for the end. Null when the organizer gave none.
    v_end_local AT TIME ZONE 'America/Chicago',
    s.address,
    -- IOS-DD-EVENTS-17: the submitter's contact details stay in
    -- user_submitted_events (admin-only) and are no longer copied onto the
    -- anon-readable listing.
    NULL,
    NULL,
    s.tags,
    s.id,
    s.user_id
  )
  -- Re-publishing an already-published submission UPDATES its row rather than
  -- creating a second listing. That is what makes this safe to call from both
  -- the human button and the AI path, and it is what AC3's re-approve-after-
  -- edit needs: the organizer's edits reach the live listing they already have.
  -- is_featured, view_count and everything an editor or the site has since set
  -- are deliberately NOT in this list.
  ON CONFLICT (submission_id) WHERE submission_id IS NOT NULL
  DO UPDATE SET
    title = EXCLUDED.title,
    date = EXCLUDED.date,
    location = EXCLUDED.location,
    category = EXCLUDED.category,
    venue = EXCLUDED.venue,
    original_description = EXCLUDED.original_description,
    price = EXCLUDED.price,
    image_url = EXCLUDED.image_url,
    source_url = EXCLUDED.source_url,
    event_start_local = EXCLUDED.event_start_local,
    event_start_utc = EXCLUDED.event_start_utc,
    event_timezone = EXCLUDED.event_timezone,
    event_end_local = EXCLUDED.event_end_local,
    event_end_utc = EXCLUDED.event_end_utc,
    end_date = EXCLUDED.end_date,
    address = EXCLUDED.address,
    contact_email = EXCLUDED.contact_email,
    contact_phone = EXCLUDED.contact_phone,
    tags = EXCLUDED.tags,
    submitted_by = EXCLUDED.submitted_by,
    -- A previously hidden or archived listing comes back when it is
    -- re-approved; otherwise a rejected-then-approved event stays invisible
    -- while every screen says it is live.
    is_hidden = false,
    hidden_at = NULL,
    archived_at = NULL,
    updated_at = now()
  RETURNING id INTO v_event_id;

  UPDATE public.user_submitted_events
  SET status = 'approved',
      admin_reviewed_at = now(),
      admin_reviewed_by = auth.uid(),
      admin_notes = coalesce(p_admin_notes, admin_notes),
      updated_at = now()
  WHERE id = p_submission_id;

  RETURN v_event_id;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_submission(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.publish_submission(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.publish_submission(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.publish_submission(uuid, text) TO service_role;

COMMENT ON FUNCTION public.publish_submission(uuid, text) IS
  'Publish a reviewed user_submitted_events row into events, mapping every collected field (WEB-ADS-008). events.date is the start instant, as event_start_utc; events.end_date is the end instant, or null when none was given. Admin or service_role only. Idempotent on submission_id.';

-- The rows already published, by the same rules.
DO $$
DECLARE
  v_rows integer;
BEGIN
  WITH ends AS (
    SELECT id,
           CASE
             WHEN event_end_local <= event_start_local
              AND event_start_local::time <> time '19:31:58'  -- no start time given
             THEN event_end_local + interval '1 day'
             ELSE event_end_local
           END AS end_local
    FROM public.events
    WHERE submission_id IS NOT NULL
      AND event_end_local IS NOT NULL
      AND end_date IS NULL
  )
  UPDATE public.events e
  SET event_end_local = ends.end_local,
      event_end_utc = ends.end_local AT TIME ZONE 'America/Chicago',
      end_date = ends.end_local AT TIME ZONE 'America/Chicago'
  FROM ends
  WHERE e.id = ends.id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RAISE NOTICE 'publish_submission: set end_date on % published submission(s)', v_rows;
END;
$$;
