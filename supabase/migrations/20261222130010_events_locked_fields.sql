-- WEB-BE-082: a date or venue an admin corrects on an event survives the next
-- crawl.
--
-- The Catch Des Moines crawler now updates a stored row when its listing moved
-- to another day, time or venue. Nothing recorded which rows a person had
-- corrected, so without this the next crawl would put the listing's value
-- back. The crawler reads this column before it updates anything, and updates
-- nothing while the column is missing, so it is safe on either side of this
-- migration.
--
-- events.locked_fields has the shape restaurants.locked_fields has
-- (20261121000070):
--   { "date": { "by": "admin", "at": "2026-12-22T15:04:05Z" }, "venue": {...} }
-- "date" holds the start, the all-day flag and the end; "venue" holds the
-- venue, the address and the pin (LOCK_GROUPS in crawlers/listing_update.py).
--
-- WHY A TRIGGER. Admins edit events from more than one screen. A signed-in
-- user's update carries auth.uid(); the crawlers and edge functions write with
-- the service key and carry none. An edit made in the SQL editor carries none
-- either: set locked_fields in the same statement to protect it.
--
-- To hand a field back to the crawl, set locked_fields to null (or remove the
-- key) in an update that changes neither the date nor the venue.
--
-- Additive: a nullable column with no default and one trigger. Edits made
-- before this ran are not known and not locked; only rows that carry
-- source_detail_url are ever updated by the crawl, and none did when this was
-- written (anon read, 2026-12-22, events dated 2026-12-20 or later).

ALTER TABLE public.events ADD COLUMN IF NOT EXISTS locked_fields jsonb;

COMMENT ON COLUMN public.events.locked_fields IS
  'WEB-BE-082: what a person corrected, as {date|venue: {by, at}}. A re-crawl never overwrites these. Null or {} means nothing is locked.';

CREATE OR REPLACE FUNCTION public.events_lock_edited_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lock jsonb := jsonb_build_object('by', 'admin', 'at', to_jsonb(now()));
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF (NEW.date, NEW.event_start_local, NEW.event_start_utc, NEW.time_tbd, NEW.end_date)
     IS DISTINCT FROM
     (OLD.date, OLD.event_start_local, OLD.event_start_utc, OLD.time_tbd, OLD.end_date) THEN
    NEW.locked_fields := coalesce(NEW.locked_fields, '{}'::jsonb) || jsonb_build_object('date', v_lock);
  END IF;
  IF (NEW.venue, NEW.location) IS DISTINCT FROM (OLD.venue, OLD.location) THEN
    NEW.locked_fields := coalesce(NEW.locked_fields, '{}'::jsonb) || jsonb_build_object('venue', v_lock);
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.events_lock_edited_fields() IS
  'WEB-BE-082: records in events.locked_fields that a signed-in user changed the date or venue, so a re-crawl leaves it alone.';

DROP TRIGGER IF EXISTS trg_events_lock_edited_fields ON public.events;
CREATE TRIGGER trg_events_lock_edited_fields
  BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.events_lock_edited_fields();

NOTIFY pgrst, 'reload schema';
