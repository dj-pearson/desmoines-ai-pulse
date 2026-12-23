import { renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WEB-ADS-042. A campaign used to stop at the newsletter form: neither an
 * account nor a checkout carried it, and GA4 got no conversion at all.
 */
const mocks = vi.hoisted(() => ({
  signUp: vi.fn(),
  signInWithOAuth: vi.fn(),
  rpc: vi.fn(),
  user: null as unknown,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signUp: mocks.signUp, signInWithOAuth: mocks.signInWithOAuth }, rpc: mocks.rpc },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuthState: () => ({ user: mocks.user }) }));

import { useSignupSourceCapture } from "@/hooks/useSignupSourceCapture";
import { signInWithOAuthProvider, signUpWithPassword } from "@/lib/authActions";
import {
  captureCampaignAttribution,
  firstTouchSource,
  resetSessionAttributionForTests,
} from "@/lib/campaignAttribution";
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from "@/lib/cookieConsent";
import { sendGa4Conversion } from "@/lib/ga4Events";
import { checkoutSource, resetPaywallFeatureForTests } from "@/lib/signupSource";

const gtag = vi.fn();
const setConsent = (analytics: boolean) =>
  localStorage.setItem(
    CONSENT_STORAGE_KEY,
    JSON.stringify({
      version: CONSENT_VERSION,
      timestamp: new Date().toISOString(),
      essential: true,
      preferences: true,
      analytics,
      advertising: false,
    }),
  );
const FROM_PAYWALL = `/auth?redirect=${encodeURIComponent("/pricing?plan=vip&billing=monthly&from=ad_free")}`;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSessionAttributionForTests();
  resetPaywallFeatureForTests();
  vi.clearAllMocks();
  mocks.user = null;
  mocks.signUp.mockResolvedValue({ data: { user: { identities: [{}] }, session: null }, error: null });
  mocks.signInWithOAuth.mockResolvedValue({ error: null });
  mocks.rpc.mockResolvedValue({ data: "recorded", error: null });
  (window as unknown as { gtag: unknown }).gtag = gtag;
  window.history.replaceState({}, "", "/");
});

describe("the source on a new account", () => {
  it("puts the landing campaign and the paywall in the email sign-up metadata", async () => {
    captureCampaignAttribution("?utm_source=facebook&utm_campaign=fall", false);
    captureCampaignAttribution("?utm_source=digest", false);
    window.history.replaceState({}, "", FROM_PAYWALL);
    await signUpWithPassword("a@example.com", "pw", { account_type: "personal" });
    expect(mocks.signUp.mock.calls[0][0].options.data).toEqual({
      account_type: "personal",
      signup_source: { utm_source: "digest", first_touch_source: "facebook", via: "ad_free" },
    });
  });

  it("leaves the metadata alone when nothing is known", async () => {
    await signUpWithPassword("a@example.com", "pw", { account_type: "personal" });
    expect(mocks.signUp.mock.calls[0][0].options.data).toEqual({ account_type: "personal" });
  });

  it("carries both through the Google round trip on the callback URL", async () => {
    captureCampaignAttribution("?utm_source=facebook", false);
    window.history.replaceState({}, "", FROM_PAYWALL);
    await signInWithOAuthProvider("google", "/events");
    const url = new URL(mocks.signInWithOAuth.mock.calls[0][0].options.redirectTo);
    expect(url.pathname).toBe("/auth/callback");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      redirect: "/events",
      utm_source: "facebook",
      from: "ad_free",
    });
  });

  const google = (ageMs: number, provider = "google") => ({
    id: "u1",
    created_at: new Date(Date.now() - ageMs).toISOString(),
    app_metadata: { provider },
    user_metadata: {},
  });
  const arrive = () =>
    renderHook(() => useSignupSourceCapture(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={["/auth/callback?utm_source=facebook&from=ad_free"]}>{children}</MemoryRouter>
      ),
    });

  it("records a new Google account once, and nothing for a returning one", () => {
    setConsent(true);
    mocks.user = google(5_000);
    arrive();
    expect(mocks.rpc).toHaveBeenCalledWith("record_signup_source", {
      p_source: { utm_source: "facebook", via: "ad_free" },
    });
    arrive();
    expect(gtag.mock.calls.filter((c) => c[1] === "sign_up")).toHaveLength(1);

    mocks.rpc.mockClear();
    mocks.user = google(86_400_000);
    arrive();
    mocks.user = google(5_000, "email");
    arrive();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("firstTouchSource", () => {
  it("survives a reload with consent while the latest campaign moves on", () => {
    captureCampaignAttribution("?utm_source=facebook", true);
    resetSessionAttributionForTests();
    captureCampaignAttribution("?utm_source=digest", true);
    resetSessionAttributionForTests();
    expect(firstTouchSource()).toBe("facebook");
    expect(checkoutSource("")).toEqual({ utm_source: "digest" });
  });
});

describe("checkoutSource", () => {
  it("sends the paywall only when it is a feature id", () => {
    expect(checkoutSource("?plan=vip&from=trip_planner")).toEqual({ from: "trip_planner" });
    expect(checkoutSource("?plan=vip&from=%3Cb%3E")).toBeNull();
  });
});

describe("GA4 conversions", () => {
  it("queues nothing without analytics consent", async () => {
    sendGa4Conversion("purchase");
    setConsent(false);
    sendGa4Conversion("generate_lead");
    await signUpWithPassword("a@example.com", "pw");
    expect(gtag).not.toHaveBeenCalled();
  });

  it("sends sign_up with consent, without the query string", async () => {
    setConsent(true);
    window.history.replaceState({}, "", "/auth?token=secret");
    await signUpWithPassword("a@example.com", "pw");
    expect(gtag).toHaveBeenCalledWith("event", "sign_up", {
      method: "email",
      page_location: `${window.location.origin}/auth`,
    });
    gtag.mockClear();
    mocks.signUp.mockResolvedValue({ data: { user: { identities: [] }, session: null }, error: null });
    await signUpWithPassword("a@example.com", "pw");
    expect(gtag, "an address that already has an account is not a sign-up").not.toHaveBeenCalled();
  });
});
