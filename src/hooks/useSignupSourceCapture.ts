import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useAuthState } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { sendGa4Conversion } from "@/lib/ga4Events";
import { createLogger } from "@/lib/logger";
import { sessionStore } from "@/lib/safeStorage";
import { rememberPaywallFeature, SIGNUP_SOURCE_METADATA_KEY, signupSource } from "@/lib/signupSource";

const log = createLogger("useSignupSourceCapture");

/** Long enough for the provider round trip, short enough to mean "just created". */
const NEW_ACCOUNT_MS = 10 * 60 * 1000;

/**
 * The part of WEB-ADS-042 a Google or Apple sign-up needs. An email sign-up
 * carries its source in the metadata and is counted in authActions; a provider
 * sign-up can do neither, so both happen here on the first signed-in render.
 * The server refuses an account over 24 hours old and never overwrites.
 * Mount once, after useCampaignAttributionCapture.
 */
export function useSignupSourceCapture(): void {
  const { search } = useLocation();
  const { user } = useAuthState();
  const handledFor = useRef<string | null>(null);

  useEffect(() => rememberPaywallFeature(search), [search]);

  const userId = user?.id ?? null;
  useEffect(() => {
    if (!user || handledFor.current === user.id) return;
    handledFor.current = user.id;
    const provider = user.app_metadata?.provider;
    const age = Date.now() - Date.parse(user.created_at ?? "");
    if (!provider || provider === "email" || !(age < NEW_ACCOUNT_MS)) return;

    const onceKey = `dmi_signup_counted:${user.id}`;
    if (!sessionStore.get<boolean>(onceKey)) {
      sessionStore.set(onceKey, true);
      sendGa4Conversion("sign_up", { method: provider });
    }

    const source = signupSource(search);
    if (!source || user.user_metadata?.[SIGNUP_SOURCE_METADATA_KEY]) return;
    void (async () => {
      const { error } = await supabase.rpc("record_signup_source" as never, { p_source: source } as never);
      if (error) log.warn("record", "Sign-up source not recorded", { code: error.code });
    })();
    // The user object changes on every token refresh; the id is the identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);
}
