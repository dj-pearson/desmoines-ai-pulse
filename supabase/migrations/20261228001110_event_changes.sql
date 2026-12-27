-- Tell people when an event they saved moves or is called off.
--
-- events.previous_days and events.event_status hold where an event stands now,
-- not when it changed or by how much, so nobody could be told. event_changes
-- keeps each change of start or status, and event_change_notices keeps who has
-- been told of which, for the notify-event-changes function.
--
-- WHAT IS RECORDED. The start is event_start_utc, else date, the order every
-- reader uses. A null status is "scheduled". Only a listed event (not hidden,
-- merged or archived) with an old or new start still ahead: nobody needs mail
-- about a show that is over, and the nightly clean-ups touch thousands.
--
-- ACCESS. Service role only: RLS on, no policies, no grants. The trigger is
-- SECURITY DEFINER because signed-in admins update events directly and cannot
-- write event_changes themselves.
--
-- disable_event_alerts_by_token also takes an event_change_notices.id now, so
-- the mail has a one-click opt-out for someone with no saved search. The id is
-- a random uuid nobody but the recipient is sent. Its signature, its answers
-- and what a saved_searches.id does are unchanged.
--
-- Additive and safe to run twice. Until it is applied the function finds no
-- table and stops without sending.

CREATE TABLE IF NOT EXISTS public.event_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  old_start timestamptz,
  new_start timestamptz,
  old_status text NOT NULL,
  new_status text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_event_changes_changed_at ON public.event_changes (changed_at);
CREATE INDEX IF NOT EXISTS idx_event_changes_event_id ON public.event_changes (event_id);

CREATE TABLE IF NOT EXISTS public.event_change_notices (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  -- "<status>|<start>" as it stood when the reader was told.
  change_key text NOT NULL,
  -- The opt-out token in the mail this notice went out in.
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  PRIMARY KEY (user_id, event_id, change_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_event_change_notices_id ON public.event_change_notices (id);
CREATE INDEX IF NOT EXISTS idx_event_change_notices_event_id ON public.event_change_notices (event_id);

ALTER TABLE public.event_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_change_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_changes, public.event_change_notices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_changes, public.event_change_notices TO service_role;

COMMENT ON TABLE public.event_changes IS
  'Each change of start or status on a listed, upcoming event. Written by trg_events_record_change, read by notify-event-changes.';
COMMENT ON TABLE public.event_change_notices IS
  'Who was told which event had changed, and to what. Claimed before the mail goes out so nobody is told twice.';

CREATE OR REPLACE FUNCTION public.events_record_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_start timestamptz := coalesce(OLD.event_start_utc, OLD.date);
  v_new_start timestamptz := coalesce(NEW.event_start_utc, NEW.date);
  v_old_status text := coalesce(OLD.event_status, 'scheduled');
  v_new_status text := coalesce(NEW.event_status, 'scheduled');
BEGIN
  IF v_old_start IS NOT DISTINCT FROM v_new_start AND v_old_status = v_new_status THEN
    RETURN NULL;
  END IF;
  IF coalesce(NEW.is_hidden, false) OR coalesce(NEW.is_merged, false) OR NEW.archived_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  -- greatest() ignores a null side; both null is not ahead.
  IF greatest(v_old_start, v_new_start) > now() THEN
    INSERT INTO public.event_changes (event_id, old_start, new_start, old_status, new_status)
    VALUES (NEW.id, v_old_start, v_new_start, v_old_status, v_new_status);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.events_record_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_events_record_change ON public.events;
CREATE TRIGGER trg_events_record_change
  AFTER UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.events_record_change();

-- 20261108000098's function with one more place to look the token up.
CREATE OR REPLACE FUNCTION public.disable_event_alerts_by_token(p_token text)
RETURNS TABLE(success boolean, already_disabled boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid;
  v_was_enabled boolean;
BEGIN
  -- Validate the shape before the cast, so a mangled link is "invalid",
  -- not a 22P02 error.
  IF p_token IS NULL
     OR lower(p_token) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  SELECT s.user_id INTO v_user_id
  FROM public.saved_searches s
  WHERE s.id = lower(p_token)::uuid;

  IF v_user_id IS NULL THEN
    SELECT n.user_id INTO v_user_id
    FROM public.event_change_notices n
    WHERE n.id = lower(p_token)::uuid;
  END IF;

  IF v_user_id IS NULL THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  -- No row reads as enabled, which is what the sender and the dashboard assume.
  SELECT coalesce(p.event_alerts_enabled, true) INTO v_was_enabled
  FROM public.user_email_preferences p
  WHERE p.user_id = v_user_id;
  v_was_enabled := coalesce(v_was_enabled, true);

  INSERT INTO public.user_email_preferences (user_id, event_alerts_enabled, weekly_digest_enabled)
  VALUES (v_user_id, false, false)
  ON CONFLICT (user_id) DO UPDATE
    SET event_alerts_enabled = false,
        updated_at = now();

  RETURN QUERY SELECT true, NOT v_was_enabled;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.disable_event_alerts_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.disable_event_alerts_by_token(text) TO anon, authenticated, service_role;

-- Hourly at :23. Credentials from Vault, as 20261221080011 does. If it fires
-- before the function is deployed it gets a 404 and nothing is sent.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping notify-event-changes schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notify-event-changes') THEN
    PERFORM cron.unschedule('notify-event-changes');
  END IF;

  PERFORM cron.schedule(
    'notify-event-changes',
    '23 * * * *',
    $cron$
    DO $inner$
    DECLARE
      v_url text := public.app_secret('supabase_url');
      v_key text := public.app_secret('service_role_key');
    BEGIN
      IF v_url IS NULL OR v_key IS NULL THEN
        RAISE EXCEPTION 'notify-event-changes not run: vault secret supabase_url or service_role_key is missing';
      END IF;
      PERFORM net.http_post(
        url     := v_url || '/functions/v1/notify-event-changes',
        body    := '{}'::jsonb,
        headers := jsonb_build_object(
                     'Authorization', 'Bearer ' || v_key,
                     'Content-Type', 'application/json',
                     'x-trigger-source', 'cron'
                   ),
        timeout_milliseconds := 60000
      );
    END
    $inner$;
    $cron$
  );
END
$$;

NOTIFY pgrst, 'reload schema';
