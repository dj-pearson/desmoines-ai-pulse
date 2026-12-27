import { beforeEach, describe, expect, it, vi } from "vitest";

const signInWithOAuth = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signInWithOAuth: (...a: unknown[]) => signInWithOAuth(...a) } },
}));

import { signInWithOAuthProvider } from "@/lib/authActions";

describe("signInWithOAuthProvider", () => {
  beforeEach(() => signInWithOAuth.mockReset().mockResolvedValue({ error: null }));

  // prompt=consent made a returning Google user approve access every time, for
  // a refresh token nothing reads.
  it.each(["google", "apple"] as const)("%s gets a return address and no extra query params", async (provider) => {
    expect(await signInWithOAuthProvider(provider, "/profile")).toEqual({ success: true });
    const [{ provider: sent, options }] = signInWithOAuth.mock.calls[0];
    expect(sent).toBe(provider);
    expect(Object.keys(options)).toEqual(["redirectTo"]);
    const url = new URL(options.redirectTo);
    expect(url.pathname).toBe("/auth/callback");
    expect(url.searchParams.get("redirect")).toBe("/profile");
  });
});
