-- WEB-ADS-042: where an account and a subscription came from.
--
-- Until now utm_* reached newsletter_subscribers and contact_submissions only,
-- so no query could say which channel brought a member or a paying one.
--
-- profiles            the campaign a sign-up arrived on, written once.
--   Email sign-ups carry it in raw_user_meta_data.signup_source, and a BEFORE
--   INSERT trigger on profiles copies it, so handle_new_user is not touched.
--   Google and Apple sign-ups carry no metadata of ours; the browser calls
--   record_signup_source() after the first sign-in, inside the same 24 hours
--   attribute_referral allows.
-- user_subscriptions  the campaign and paywall feature of the checkout that
--   created the row, written by stripe-webhook from the session's metadata.
--
-- The values come from a URL, so they are labels: length-limited, pattern
-- checked, and read by nothing that decides a plan or a price.
--
-- BACKWARD COMPATIBILITY: additive. Nullable columns, new functions, new
-- triggers. The insert trigger swallows its own errors: a lost label is never
-- worth a failed sign-up.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS first_touch_source text NULL,
  ADD COLUMN IF NOT EXISTS signup_utm_source text NULL,
  ADD COLUMN IF NOT EXISTS signup_utm_medium text NULL,
  ADD COLUMN IF NOT EXISTS signup_utm_campaign text NULL,
  ADD COLUMN IF NOT EXISTS signup_via text NULL;

ALTER TABLE public.user_subscriptions
  ADD COLUMN IF NOT EXISTS utm_source text NULL,
  ADD COLUMN IF NOT EXISTS utm_medium text NULL,
  ADD COLUMN IF NOT EXISTS utm_campaign text NULL,
  ADD COLUMN IF NOT EXISTS paywall_feature text NULL;

COMMENT ON COLUMN public.profiles.first_touch_source IS
  'utm_source of the first campaign this browser remembered; signup_utm_source is the latest one before sign-up.';
COMMENT ON COLUMN public.profiles.signup_via IS
  'Paywall feature id that sent this person to sign up, when one did.';

-- Same rule as cleanLabel() in supabase/functions/_shared/signupSource.ts.
CREATE OR REPLACE FUNCTION public.clean_source_label(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN left(btrim(p_value), 100) ~ '^[A-Za-z0-9][A-Za-z0-9 _.:+|/()&%-]{0,99}$'
    THEN left(btrim(p_value), 100)
  END;
$$;
REVOKE ALL ON FUNCTION public.clean_source_label(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.profiles_signup_source_from_metadata()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_source jsonb;
BEGIN
  -- Whatever a client put in these columns is dropped; the metadata decides.
  NEW.first_touch_source := NULL;
  NEW.signup_utm_source := NULL;
  NEW.signup_utm_medium := NULL;
  NEW.signup_utm_campaign := NULL;
  NEW.signup_via := NULL;
  BEGIN
    SELECT raw_user_meta_data -> 'signup_source' INTO v_source
    FROM auth.users WHERE id = NEW.user_id;
    IF jsonb_typeof(v_source) = 'object' THEN
      NEW.first_touch_source := public.clean_source_label(v_source ->> 'first_touch_source');
      NEW.signup_utm_source := public.clean_source_label(v_source ->> 'utm_source');
      NEW.signup_utm_medium := public.clean_source_label(v_source ->> 'utm_medium');
      NEW.signup_utm_campaign := public.clean_source_label(v_source ->> 'utm_campaign');
      NEW.signup_via := public.clean_source_label(v_source ->> 'via');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'profiles_signup_source_from_metadata: % not recorded: % (%)',
      NEW.user_id, SQLERRM, SQLSTATE;
  END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.profiles_signup_source_from_metadata() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS profiles_signup_source_from_metadata ON public.profiles;
CREATE TRIGGER profiles_signup_source_from_metadata
  BEFORE INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_signup_source_from_metadata();

-- A member can update their own profiles row, so without this they could
-- rewrite where they came from. SECURITY INVOKER on purpose: current_user is
-- then the API role for a direct PATCH and the owner inside
-- record_signup_source().
CREATE OR REPLACE FUNCTION public.profiles_signup_source_pin()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    NEW.first_touch_source := OLD.first_touch_source;
    NEW.signup_utm_source := OLD.signup_utm_source;
    NEW.signup_utm_medium := OLD.signup_utm_medium;
    NEW.signup_utm_campaign := OLD.signup_utm_campaign;
    NEW.signup_via := OLD.signup_via;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_signup_source_pin ON public.profiles;
CREATE TRIGGER profiles_signup_source_pin
  BEFORE UPDATE OF first_touch_source, signup_utm_source, signup_utm_medium,
    signup_utm_campaign, signup_via ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_signup_source_pin();

CREATE OR REPLACE FUNCTION public.record_signup_source(p_source jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_created timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 'not_signed_in';
  END IF;
  SELECT created_at INTO v_created FROM auth.users WHERE id = v_uid;
  IF v_created IS NULL OR v_created < now() - interval '24 hours' THEN
    RETURN 'account_too_old';
  END IF;

  UPDATE public.profiles SET
    first_touch_source = public.clean_source_label(p_source ->> 'first_touch_source'),
    signup_utm_source = public.clean_source_label(p_source ->> 'utm_source'),
    signup_utm_medium = public.clean_source_label(p_source ->> 'utm_medium'),
    signup_utm_campaign = public.clean_source_label(p_source ->> 'utm_campaign'),
    signup_via = public.clean_source_label(p_source ->> 'via')
  WHERE user_id = v_uid
    AND COALESCE(first_touch_source, signup_utm_source, signup_utm_medium,
                 signup_utm_campaign, signup_via) IS NULL;
  RETURN CASE WHEN FOUND THEN 'recorded' ELSE 'not_recorded' END;
END;
$$;
REVOKE ALL ON FUNCTION public.record_signup_source(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_signup_source(jsonb) TO authenticated;

-- Accounts created with the metadata before this was applied.
UPDATE public.profiles p SET
  first_touch_source = public.clean_source_label(u.raw_user_meta_data -> 'signup_source' ->> 'first_touch_source'),
  signup_utm_source = public.clean_source_label(u.raw_user_meta_data -> 'signup_source' ->> 'utm_source'),
  signup_utm_medium = public.clean_source_label(u.raw_user_meta_data -> 'signup_source' ->> 'utm_medium'),
  signup_utm_campaign = public.clean_source_label(u.raw_user_meta_data -> 'signup_source' ->> 'utm_campaign'),
  signup_via = public.clean_source_label(u.raw_user_meta_data -> 'signup_source' ->> 'via')
FROM auth.users u
WHERE u.id = p.user_id
  AND jsonb_typeof(u.raw_user_meta_data -> 'signup_source') = 'object'
  AND p.signup_utm_source IS NULL AND p.signup_utm_campaign IS NULL AND p.signup_via IS NULL;

NOTIFY pgrst, 'reload schema';
