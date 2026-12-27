-- One alert per bulk correction, not one an hour.
--
-- notify-event-changes tells nobody about a burst: more than 50 events changing
-- within an hour, which is a data fix and not news. The burst stays inside the
-- 48 hours the function reads, so without a record of it every hourly run would
-- fail for it again. Each row here is a burst that has been reported.
--
-- Service role only. Additive and safe to run twice. Until it is applied, a
-- burst is reported by every run that still sees it.

CREATE TABLE IF NOT EXISTS public.event_change_bursts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_change_at timestamptz NOT NULL,
  last_change_at timestamptz NOT NULL,
  event_count integer NOT NULL,
  reported_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_event_change_bursts_last_change_at
  ON public.event_change_bursts (last_change_at);

ALTER TABLE public.event_change_bursts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_change_bursts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_change_bursts TO service_role;

COMMENT ON TABLE public.event_change_bursts IS
  'Bulk event corrections notify-event-changes kept quiet about and has already reported to the admin.';

NOTIFY pgrst, 'reload schema';
