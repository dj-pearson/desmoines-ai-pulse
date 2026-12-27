-- Google and Apple sign-ups answered "Email me about events" and only the
-- consent_records row kept the answer. profiles.communication_preferences had
-- no email_notifications key, and the lifecycle classifiers read a missing key
-- as "yes", so a person who left the box unticked was eligible for onboarding,
-- milestone and re-engagement mail.
--
-- Copies each such user's latest marketing_email answer onto the profile. A
-- profile that already has the key is left alone, and so is one with no
-- recorded answer. Data only, safe to run again.

DO $$
DECLARE
  v_declined integer;
  v_accepted integer;
  v_unknown integer;
BEGIN
  WITH latest AS (
    SELECT DISTINCT ON (c.user_id) c.user_id, c.granted
    FROM public.consent_records c
    WHERE c.consent_type = 'marketing_email' AND c.user_id IS NOT NULL
    ORDER BY c.user_id, c.recorded_at DESC, c.id DESC
  ), filled AS (
    UPDATE public.profiles p
    SET communication_preferences =
      COALESCE(p.communication_preferences::jsonb, '{}'::jsonb)
      || jsonb_build_object('email_notifications', l.granted)
    FROM latest l
    WHERE p.user_id = l.user_id
      AND jsonb_typeof(COALESCE(p.communication_preferences::jsonb, '{}'::jsonb)) = 'object'
      AND NOT COALESCE(p.communication_preferences::jsonb, '{}'::jsonb) ? 'email_notifications'
    RETURNING l.granted
  )
  SELECT count(*) FILTER (WHERE NOT granted), count(*) FILTER (WHERE granted)
  INTO v_declined, v_accepted
  FROM filled;

  SELECT count(*) INTO v_unknown
  FROM public.profiles p
  WHERE NOT COALESCE(p.communication_preferences::jsonb, '{}'::jsonb) ? 'email_notifications';

  RAISE NOTICE 'marketing email answer copied to the profile: % declined, % accepted; % profiles have no recorded answer and were left alone',
    v_declined, v_accepted, v_unknown;
END $$;
