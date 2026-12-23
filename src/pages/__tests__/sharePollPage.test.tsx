/**
 * WEB-SHARE-006: /in/:code, the "Who's in?" vote page. Drives the page
 * through the RPCs it calls (get_share_poll, cast_share_poll_vote) with the
 * Supabase client mocked, and the keyboard through user-event.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
const eventRow = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));

vi.mock("@/integrations/supabase/client", () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    is: () => chain,
    maybeSingle: async () => ({ data: eventRow.value, error: null }),
  };
  return { supabase: { rpc: (...a: unknown[]) => rpc(...a), from: () => chain } };
});
vi.mock("@/contexts/AuthContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/AuthContext")>()),
  useOptionalAuthState: () => (auth.user ? { user: auth.user } : undefined),
}));
vi.mock("@/lib/errorHandler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/errorHandler")>()),
  handleError: vi.fn(),
  captureHandledError: vi.fn(),
}));

import SharePoll from "@/pages/SharePoll";
import { storage } from "@/lib/safeStorage";
import { SHARE_POLL_VOTER_NAME_KEY } from "@/hooks/useSharePoll";

function row(overrides: Record<string, unknown> = {}) {
  return {
    code: "ab12cd34ef56",
    title: "Jazz in July",
    target_type: "event",
    target_id: "e-1",
    created_at: "2026-12-20T00:00:00Z",
    expires_at: "2027-01-19T00:00:00Z",
    is_expired: false,
    in_count: 2,
    maybe_count: 1,
    out_count: 0,
    in_names: ["Sam", "Ana"],
    maybe_names: ["Lee"],
    out_names: [],
    my_choice: null,
    my_name: null,
    ...overrides,
  };
}

function renderAt(url = "/in/ab12cd34ef56") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/in/:code" element={<SharePoll />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
}

function answerGet(data: unknown) {
  rpc.mockImplementation(async (name: string) => {
    if (name === "get_share_poll") return { data, error: null };
    throw new Error(`unexpected rpc ${name}`);
  });
}

// The fixtures use near-future dates (a poll's expires_at, an event and a trip
// in 2027). Pin the clock so they keep meaning "upcoming" after those days
// pass (check-fixture-dates).
beforeAll(() => {
  vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

const choiceButton = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  rpc.mockReset();
  auth.user = null;
  eventRow.value = null;
  storage.remove(SHARE_POLL_VOTER_NAME_KEY);
  document.head.innerHTML = "";
});

describe("/in/:code", () => {
  it("shows the title, the tally with first names, and three large buttons", async () => {
    eventRow.value = {
      id: "e-1",
      title: "Jazz in July",
      date: "2027-07-10T23:00:00Z",
      event_start_utc: "2027-07-10T23:00:00Z",
      venue: "Western Gateway Park",
      location: "Des Moines",
    };
    answerGet([row()]);
    renderAt();

    expect(await screen.findByRole("heading", { level: 1, name: "Who's in for Jazz in July?" })).toBeTruthy();
    expect(await screen.findByText("Western Gateway Park")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "3 answers so far" })).toBeTruthy();
    expect(screen.getByText("Sam, Ana")).toBeTruthy();
    expect(screen.getByText("Lee")).toBeTruthy();

    for (const name of [/I'm in/, /Maybe/, /Can't make it/]) {
      const button = choiceButton(name);
      // min-h-14 is 56px, over the 44px touch target.
      expect(button.className).toContain("min-h-14");
      expect(button.getAttribute("aria-pressed")).toBe("false");
    }
    expect(document.querySelector('[data-share-poll="signup"]')).toBeNull();
  });

  it("is noindex and titles the page Who's in for <title>?", async () => {
    answerGet([row()]);
    renderAt();
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow");
      expect(document.head.querySelector('meta[property="og:title"]')?.getAttribute("content")).toContain(
        "Who's in for Jazz in July?",
      );
    });
  });

  it("asks for a first name before voting and casts nothing without one", async () => {
    answerGet([row()]);
    const user = userEvent.setup();
    renderAt();
    await screen.findByRole("heading", { level: 1 });

    await user.click(choiceButton(/I'm in/));
    expect(screen.getByText(/Add your first name/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Your first name"));
    expect(rpc).not.toHaveBeenCalledWith("cast_share_poll_vote", expect.anything());
  });

  it("votes by keyboard alone, then marks the choice and shows the sign-up link to a signed-out voter", async () => {
    answerGet([row()]);
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "get_share_poll") return { data: [row()], error: null };
      if (name === "cast_share_poll_vote") {
        return {
          data: [row({ in_count: 3, in_names: ["Sam", "Ana", "Jo"], my_choice: args.p_choice, my_name: args.p_voter_name })],
          error: null,
        };
      }
      throw new Error(name);
    });
    const user = userEvent.setup();
    renderAt();
    await screen.findByRole("heading", { level: 1 });

    const field = screen.getByLabelText("Your first name");
    field.focus();
    await user.keyboard("Jo");
    // Enter in the field must not cast a vote.
    await user.keyboard("{Enter}");
    expect(rpc).not.toHaveBeenCalledWith("cast_share_poll_vote", expect.anything());

    await user.tab();
    expect(document.activeElement).toBe(choiceButton(/I'm in/));
    await user.keyboard("{Enter}");

    await waitFor(() => expect(choiceButton(/I'm in/).getAttribute("aria-pressed")).toBe("true"));
    const cast = rpc.mock.calls.find(([n]) => n === "cast_share_poll_vote");
    expect(cast?.[1]).toMatchObject({ p_code: "ab12cd34ef56", p_voter_name: "Jo", p_choice: "in" });
    expect(screen.getByText("You're in.")).toBeTruthy();
    expect(screen.getByText("Sam, Ana, Jo")).toBeTruthy();

    const signup = screen.getByRole("link", { name: "Get Des Moines Insider picks every week" });
    expect(signup.getAttribute("href")).toBe("/auth?mode=signup&redirect=%2Fin%2Fab12cd34ef56");
  });

  it("a repeat visit shows the earlier choice and lets the visitor change it", async () => {
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "get_share_poll") return { data: [row({ my_choice: "maybe", my_name: "Jo" })], error: null };
      if (name === "cast_share_poll_vote") {
        return { data: [row({ my_choice: args.p_choice, my_name: "Jo" })], error: null };
      }
      throw new Error(name);
    });
    const user = userEvent.setup();
    renderAt();

    await waitFor(() => expect(choiceButton(/Maybe/).getAttribute("aria-pressed")).toBe("true"));
    expect((screen.getByLabelText("Your first name") as HTMLInputElement).value).toBe("Jo");
    expect(screen.getByText("You're a maybe.")).toBeTruthy();

    await user.click(choiceButton(/Can't make it/));
    await waitFor(() => expect(choiceButton(/Can't make it/).getAttribute("aria-pressed")).toBe("true"));
    expect(choiceButton(/Maybe/).getAttribute("aria-pressed")).toBe("false");
  });

  it("does not offer sign-up to a voter who is already signed in", async () => {
    auth.user = { id: "u-1" };
    answerGet([row({ my_choice: "in", my_name: "Jo" })]);
    renderAt();
    await waitFor(() => expect(choiceButton(/I'm in/).getAttribute("aria-pressed")).toBe("true"));
    expect(screen.queryByRole("link", { name: /picks every week/ })).toBeNull();
  });

  it("a closed poll shows the tally with the buttons disabled", async () => {
    answerGet([row({ is_expired: true })]);
    renderAt();
    expect(await screen.findByText("This poll has closed.")).toBeTruthy();
    for (const name of [/I'm in/, /Maybe/, /Can't make it/]) {
      expect((choiceButton(name) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText("Sam, Ana")).toBeTruthy();
  });

  it("a vote the server refuses says why", async () => {
    rpc.mockImplementation(async (name: string) => {
      if (name === "get_share_poll") return { data: [row({ my_name: "Jo" })], error: null };
      return { data: null, error: { message: "share_poll_full", code: "P0001" } };
    });
    const user = userEvent.setup();
    renderAt();
    await screen.findByRole("heading", { level: 1 });
    await user.type(screen.getByLabelText("Your first name"), "Jo");
    await user.click(choiceButton(/I'm in/));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(within(screen.getByRole("alert")).getByText(/200 answers/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /picks every week/ })).toBeNull();
  });

  it("an unknown code is not found, not an error", async () => {
    answerGet([]);
    renderAt();
    expect(await screen.findByRole("heading", { name: "This poll isn't available" })).toBeTruthy();
  });

  it("a failed read is an error, not a not-found", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom", code: "XX000" } });
    renderAt();
    expect(await screen.findByRole("heading", { name: "We couldn't load this poll" })).toBeTruthy();
  });

  it("a trip poll shows the plan's dates, stops and a link to the shared plan", async () => {
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "get_share_poll") return { data: [row({ title: "Saturday downtown", target_type: "trip", target_id: "t-1" })], error: null };
      if (name === "get_share_poll_trip") {
        expect(args).toEqual({ p_code: "ab12cd34ef56" });
        return {
          data: {
            title: "Saturday downtown",
            start_date: "2027-01-09",
            end_date: "2027-01-09",
            stop_count: 3,
            day_count: 1,
            stops: [
              { day_number: 1, name: "Des Moines Art Center" },
              { day_number: 1, name: "Zombie Burger" },
            ],
            share_code: "plan123abc",
          },
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${name}`);
    });
    renderAt();

    expect(await screen.findByRole("heading", { level: 1, name: "Who's in for Saturday downtown?" })).toBeTruthy();
    expect(await screen.findByText("Saturday, Jan 9, 3 stops")).toBeTruthy();
    expect(screen.getByText("Des Moines Art Center")).toBeTruthy();
    expect(screen.getByText("Zombie Burger")).toBeTruthy();
    expect(screen.getByText("and 1 more stop")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the whole plan" }).getAttribute("href")).toBe("/trips/shared/plan123abc");
    expect(screen.queryByText("A Des Moines plan a friend made.")).toBeNull();
  });

  it("a trip poll falls back to the generic line when the summary read fails", async () => {
    rpc.mockImplementation(async (name: string) => {
      if (name === "get_share_poll") return { data: [row({ target_type: "trip", target_id: "t-1" })], error: null };
      return { data: null, error: { message: "Could not find the function", code: "PGRST202" } };
    });
    renderAt();
    expect(await screen.findByText("A Des Moines plan a friend made.")).toBeTruthy();
    expect(document.querySelector('[data-share-poll="trip-summary"]')).toBeNull();
    expect(screen.getByRole("button", { name: /I'm in/ })).toBeTruthy();
  });
});
