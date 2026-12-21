/**
 * WEB-SHARE-004: "Copy this plan" on a shared plan. Signed out, it sends the
 * visitor to sign up with a return path that brings them back to the plan with
 * ?copy=1 and keeps the sharer's ?ref=. Signed in (or back from /auth), it
 * calls copy_shared_trip and opens the copy in /trip-planner with a toast.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
const handleError = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();
let authState: { user: { id: string } | null; isLoading: boolean } | undefined;

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/lib/errorHandler", () => ({
  handleError: (...a: unknown[]) => handleError(...a),
}));
vi.mock("@/lib/toast", () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
  },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useOptionalAuthState: () => authState,
}));

import { CopySharedTripButton } from "@/components/CopySharedTripButton";
import { getSafeRedirectUrl } from "@/lib/redirectSafety";
import { SharePrompt, SHARE_PROMPT_TEXT } from "@/components/SharePrompt";
import { storage } from "@/lib/safeStorage";
import { SHARE_PROMPT_STORAGE_KEY, resetSharePromptBusForTests, sharePromptKey } from "@/lib/sharePrompt";
import {
  copyAuthHref,
  copyReturnPath,
  plannerPathForTrip,
  wantsCopy,
  withoutCopyParam,
} from "@/lib/copySharedTrip";

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{`${pathname}${search}`}</output>;
}

function renderAt(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route
            path="/trips/shared/:code"
            element={
              <>
                <CopySharedTripButton code="c0de" />
                <Where />
              </>
            }
          />
          <Route path="/trip-planner" element={<PlannerStub />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Stands in for the planner: mounts the copy's SharePrompt after navigation. */
function PlannerStub() {
  const { search } = useLocation();
  const tripId = new URLSearchParams(search).get("trip") ?? "none";
  return (
    <>
      <Where />
      <SharePrompt itemKey={sharePromptKey("trip", tripId)} onSend={() => {}} />
    </>
  );
}

const where = () => screen.getByTestId("where").textContent;

describe("copySharedTrip helpers", () => {
  it("adds copy=1 to the return path and keeps ref and utm", () => {
    const path = copyReturnPath("/trips/shared/c0de", "?ref=ABC123&utm_source=share");
    const params = new URLSearchParams(path.split("?")[1]);
    expect(path.startsWith("/trips/shared/c0de?")).toBe(true);
    expect(params.get("copy")).toBe("1");
    expect(params.get("ref")).toBe("ABC123");
    expect(params.get("utm_source")).toBe("share");
  });

  it("builds an /auth href whose redirect survives the open-redirect check", () => {
    const href = copyAuthHref("/trips/shared/c0de", "?ref=ABC123");
    const url = new URL(href, "https://x.invalid");
    expect(url.pathname).toBe("/auth");
    expect(url.searchParams.get("mode")).toBe("signup");
    const redirect = url.searchParams.get("redirect");
    // Auth.tsx sends the user to getSafeRedirectUrl(redirect, "/") after sign-in.
    expect(getSafeRedirectUrl(redirect, "/")).toBe("/trips/shared/c0de?ref=ABC123&copy=1");
  });

  it("reads and strips the copy flag", () => {
    expect(wantsCopy("?ref=A&copy=1")).toBe(true);
    expect(wantsCopy("?ref=A")).toBe(false);
    expect(withoutCopyParam("?ref=A&copy=1")).toBe("?ref=A");
    expect(withoutCopyParam("?copy=1")).toBe("");
    expect(plannerPathForTrip("t-1")).toBe("/trip-planner?trip=t-1");
  });
});

describe("CopySharedTripButton (WEB-SHARE-004)", () => {
  beforeEach(() => {
    rpc.mockReset();
    handleError.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    authState = { user: null, isLoading: false };
    storage.remove(SHARE_PROMPT_STORAGE_KEY);
    resetSharePromptBusForTests();
  });

  it("signed out: sends the visitor to sign up with a return path back to the plan, and copies nothing", () => {
    renderAt("/trips/shared/c0de?ref=ABC123");
    fireEvent.click(screen.getByRole("button", { name: "Copy this plan" }));

    const url = new URL(where() ?? "", "https://x.invalid");
    expect(url.pathname).toBe("/auth");
    expect(url.searchParams.get("redirect")).toBe("/trips/shared/c0de?ref=ABC123&copy=1");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("outside an AuthProvider behaves as signed out", () => {
    authState = undefined;
    renderAt("/trips/shared/c0de");
    fireEvent.click(screen.getByRole("button", { name: "Copy this plan" }));
    expect(new URL(where() ?? "", "https://x.invalid").pathname).toBe("/auth");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("signed in: copies the plan and lands on the copy in the planner with a toast", async () => {
    authState = { user: { id: "u1" }, isLoading: false };
    rpc.mockResolvedValue({ data: "new-trip-id", error: null });
    renderAt("/trips/shared/c0de");

    fireEvent.click(screen.getByRole("button", { name: "Copy this plan" }));

    await waitFor(() => expect(where()).toBe("/trip-planner?trip=new-trip-id"));
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("copy_shared_trip", { p_share_code: "c0de" });
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("saving a copy asks for the share prompt, which shows on the planner (WEB-SHARE-010)", async () => {
    authState = { user: { id: "u1" }, isLoading: false };
    rpc.mockResolvedValue({ data: "new-trip-id", error: null });
    renderAt("/trips/shared/c0de");
    // Counter-assertion: no offer before the copy.
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Copy this plan" }));

    await waitFor(() => expect(where()).toBe("/trip-planner?trip=new-trip-id"));
    expect(screen.getByRole("button", { name: SHARE_PROMPT_TEXT })).toBeTruthy();
  });

  it("a failed copy asks for no share prompt", async () => {
    authState = { user: { id: "u1" }, isLoading: false };
    rpc.mockResolvedValue({ data: null, error: null });
    renderAt("/trips/shared/c0de");
    fireEvent.click(screen.getByRole("button", { name: "Copy this plan" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: SHARE_PROMPT_TEXT })).toBeNull();
  });

  it("back from /auth with ?copy=1: copies once, without a click", async () => {
    authState = { user: { id: "u1" }, isLoading: false };
    rpc.mockResolvedValue({ data: "new-trip-id", error: null });
    renderAt("/trips/shared/c0de?ref=ABC123&copy=1");

    await waitFor(() => expect(where()).toBe("/trip-planner?trip=new-trip-id"));
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("copy_shared_trip", { p_share_code: "c0de" });
  });

  it("does not resume the copy while auth is still loading, or for a signed-out return", async () => {
    authState = { user: null, isLoading: true };
    renderAt("/trips/shared/c0de?copy=1");
    expect(screen.getByRole("button", { name: "Copy this plan" })).toBeDisabled();
    // Counter-assertion that the effect has had its chance to run.
    await waitFor(() => expect(where()).toBe("/trips/shared/c0de?copy=1"));
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an unshared plan copies nothing and says why", async () => {
    authState = { user: { id: "u1" }, isLoading: false };
    rpc.mockResolvedValue({ data: null, error: null });
    renderAt("/trips/shared/c0de");

    fireEvent.click(screen.getByRole("button", { name: "Copy this plan" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(where()).toBe("/trips/shared/c0de");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("a failed request is reported and stays on the plan", async () => {
    authState = { user: { id: "u1" }, isLoading: false };
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    renderAt("/trips/shared/c0de");

    fireEvent.click(screen.getByRole("button", { name: "Copy this plan" }));

    await waitFor(() => expect(handleError).toHaveBeenCalledTimes(1));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(where()).toBe("/trips/shared/c0de");
  });
});
