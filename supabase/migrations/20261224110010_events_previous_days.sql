-- WEB-BE-082: an event that moved to another day keeps its old link.
--
-- An event has no stored slug. Its URL is <title>-<YYYY-MM-DD>, the Central day
-- it starts, so when a crawl or an admin moves the date, every shared and
-- indexed copy of the old URL stops finding it. This keeps the days a row used
-- to be on. src/hooks/useEventBySlug.ts and functions/_middleware.ts look here
-- last, by day and exact title, and send the visitor to the current URL.
--
-- The day is computed the way the slug is (createEventSlugWithCentralTime:
-- event_start_utc, else date), not read from event_local_date, which follows
-- `date` alone and is a generated column a BEFORE trigger sees as null.
--
-- A trigger, because the crawler, two edge functions and several admin screens
-- all write these columns. Moving back to an earlier day takes that day off the
-- list, and only the latest 20 are kept.
--
-- Additive: a nullable column, an index on it and one trigger. Moves made
-- before this is applied were not recorded and are not recovered. Both readers
-- treat the missing column as "nothing moved".

ALTER TABLE public.events ADD COLUMN IF NOT EXISTS previous_days date[];

COMMENT ON COLUMN public.events.previous_days IS
  'WEB-BE-082: Central days this event was listed on before it moved, oldest first. Kept by a trigger so the old dated URL can redirect.';

CREATE INDEX IF NOT EXISTS idx_events_previous_days
  ON public.events USING gin (previous_days) WHERE previous_days IS NOT NULL;

CREATE OR REPLACE FUNCTION public.events_remember_previous_day()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old date := (coalesce(OLD.event_start_utc, OLD.date) AT TIME ZONE 'America/Chicago')::date;
  v_new date := (coalesce(NEW.event_start_utc, NEW.date) AT TIME ZONE 'America/Chicago')::date;
  v_days date[];
BEGIN
  IF v_old IS NULL OR v_new IS NULL OR v_old = v_new THEN
    RETURN NEW;
  END IF;
  v_days := array_append(array_remove(array_remove(NEW.previous_days, v_old), v_new), v_old);
  NEW.previous_days := v_days[greatest(1, cardinality(v_days) - 19):];
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.events_remember_previous_day() IS
  'WEB-BE-082: appends the old Central day to events.previous_days when an event moves to another day.';

DROP TRIGGER IF EXISTS trg_events_remember_previous_day ON public.events;
CREATE TRIGGER trg_events_remember_previous_day
  BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.events_remember_previous_day();

NOTIFY pgrst, 'reload schema';
