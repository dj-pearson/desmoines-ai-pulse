import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

/**
 * A Google or Apple sign-up that leaves "Email me" unticked must be stored as
 * a no. The mailers read a missing email_notifications as consent.
 */
const updates: Record<string, unknown>[] = [];
let failWrites = 0;
const toast = vi.fn();
const session = { user: { id: "u1", user_metadata: {} } };

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/lib/consentLog", () => ({ logConsent: vi.fn(async () => undefined) }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn(), ErrorSeverity: { WARNING: "warning" } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null }) },
    },
    from: (table: string) => {
      const read = table === "profiles"
        ? { data: { communication_preferences: { taste_preferences: { likes: ["Music"] } } }, error: null }
        : { data: [], error: null };
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "limit"]) chain[m] = () => chain;
      chain.single = async () => read;
      chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(read).then(ok);
      chain.update = (patch: Record<string, unknown>) => ({
        eq: async () => {
          if (failWrites > 0) {
            failWrites--;
            return { error: { message: "offline" } };
          }
          updates.push(patch);
          return { error: null };
        },
      });
      return chain;
    },
  },
}));

import AuthCallback from "@/pages/AuthCallback";

async function finish({ marketing = false } = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/auth/callback?flow=oauth"]}>
        <Routes>
          <Route path="/auth/callback" element={<AuthCallback />} />
          <Route path="/" element={<p>home</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByLabelText("I'm 13 or older"));
  await userEvent.click(screen.getByRole("checkbox", { name: /I agree/ }));
  if (marketing) await userEvent.click(screen.getByRole("checkbox", { name: /Email me/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(screen.getByText("home")).toBeTruthy());
}

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

beforeEach(() => {
  updates.length = 0;
  failWrites = 0;
  toast.mockClear();
});

describe("finish setting up after Google or Apple", () => {
  it("an unticked email box is written as false, beside what the bag already held", async () => {
    await finish();
    expect(updates).toEqual([
      {
        communication_preferences: {
          taste_preferences: { likes: ["Music"] },
          email_notifications: false,
          event_recommendations: false,
        },
      },
    ]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("a ticked box is written as true", async () => {
    await finish({ marketing: true });
    expect(updates[0].communication_preferences).toMatchObject({ email_notifications: true });
  });

  it("one failed write is retried without a word", async () => {
    failWrites = 1;
    await finish();
    expect(updates).toHaveLength(1);
    expect(toast).not.toHaveBeenCalled();
  });

  it("two failed writes still let the person in, and point to Settings", async () => {
    failWrites = 2;
    await finish();
    expect(updates).toHaveLength(0);
    expect(toast).toHaveBeenCalledOnce();
    expect(toast.mock.calls[0][0].description).toContain("Settings");
  });
});
