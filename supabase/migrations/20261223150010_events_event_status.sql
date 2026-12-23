-- WEB-BE-082: record that an event was cancelled or postponed.
--
-- Sources announce it in schema.org eventStatus or in the title, and until now
-- nothing kept it: a cancelled show stayed listed as an ordinary one.
--
-- null means no source said, which every reader treats as scheduled, so
-- existing rows need no backfill. Writers: crawlers/catchdesmoines_crawler.py
-- and firecrawl-scraper. Both work without the column and start using it on
-- their next run after this is applied.
--
-- Additive: a nullable column with no default. Shipped mobile binaries select
-- their columns by name or ignore unknown keys, so they are unaffected.

ALTER TABLE public.events ADD COLUMN IF NOT EXISTS event_status text
  CONSTRAINT events_event_status_check
  CHECK (event_status IN ('scheduled', 'cancelled', 'postponed'));

COMMENT ON COLUMN public.events.event_status IS
  'WEB-BE-082: scheduled, cancelled or postponed, as the source states it. Null means no source said; treat as scheduled.';

-- The site reads the few rows that are not going ahead, on every events list.
CREATE INDEX IF NOT EXISTS idx_events_called_off
  ON public.events (date) WHERE event_status IN ('cancelled', 'postponed');

-- The lock trigger from 20261222130010, plus "status": what a signed-in admin
-- sets, a re-crawl leaves alone.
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
  IF NEW.event_status IS DISTINCT FROM OLD.event_status THEN
    NEW.locked_fields := coalesce(NEW.locked_fields, '{}'::jsonb) || jsonb_build_object('status', v_lock);
  END IF;
  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';
