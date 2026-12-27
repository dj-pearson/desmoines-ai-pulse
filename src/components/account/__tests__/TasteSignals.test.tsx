import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Answer = { data: unknown; error: unknown };
const state = { signals: { data: [], error: null } as Answer, forget: { data: null, error: null } as Answer, tags: [] as string[] };
const rpc = vi.fn(async (name: string, _args?: unknown) => (name === "get_my_taste_signals" ? state.signals : state.forget));
const updateInterestTags = vi.fn(async (tags: string[]) => {
  state.tags = tags;
});
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (name: string, args?: unknown) => rpc(name, args) } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({ preferences: { interests: { tags: state.tags } }, updateInterestTags }),
}));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));

import { TasteSignals } from "@/components/account/TasteSignals";

const signal = (category: string, over: Record<string, unknown> = {}) => ({
  category,
  likes: 0,
  boosts: 0,
  opens: 0,
  skips: 0,
  saves: 0,
  views: 0,
  last_signal_at: "2026-01-01T00:00:00Z",
  direction: "more",
  ...over,
});
const LEARNED = [
  signal("Music", { likes: 6, saves: 2 }),
  signal("Sports", { skips: 4, direction: "less" }),
  signal("", { opens: 1 }),
];

let client: QueryClient;
function show(suggestionsOn = true) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TasteSignals suggestionsOn={suggestionsOn} />
    </QueryClientProvider>,
  );
}
/** The server's answer after a removal, so the refetch agrees with the page. */
const drop = (category: string) =>
  rpc.mockImplementationOnce(async () => {
    state.signals = { data: (state.signals.data as { category: string }[]).filter((s) => s.category !== category), error: null };
    return state.forget;
  });

beforeEach(() => {
  rpc.mockClear();
  updateInterestTags.mockClear();
  Object.assign(state, { signals: { data: LEARNED, error: null }, forget: { data: null, error: null }, tags: [] });
});

describe("TasteSignals", () => {
  it("puts every signal in words, with a Remove named for it", async () => {
    show();
    expect(screen.getByRole("status", { name: /Loading/ })).toBeTruthy();
    expect(await screen.findByText("Music: 6 likes, 2 saves in your history")).toBeTruthy();
    expect(screen.getByText("Showing you less Sports: 4 skips")).toBeTruthy();
    expect(screen.getByText("Events with no category: 1 opened")).toBeTruthy();
    for (const name of ["Music", "Sports", "Events with no category"]) {
      expect(screen.getByRole("button", { name: `Remove ${name}` })).toBeTruthy();
    }
    expect(screen.queryByText(/none of these are being used/)).toBeNull();
  });

  it("says the signals are unused while suggestions are off", async () => {
    show(false);
    expect(await screen.findByText(/none of these are being used/)).toBeTruthy();
  });

  it("removes one, refreshes the rail and moves focus to the next Remove", async () => {
    show();
    const button = await screen.findByRole("button", { name: "Remove Music" });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    drop("Music");
    await userEvent.click(button);
    await waitFor(() => expect(screen.queryByText(/^Music:/)).toBeNull());
    expect(rpc).toHaveBeenCalledWith("forget_taste_signal", { p_category: "Music" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove Sports" })).toHaveFocus());
    expect(screen.getByText("Music removed.")).toBeTruthy();
    const keys = invalidate.mock.calls.map(([f]) => (f?.queryKey as string[])[0]);
    expect(keys).toEqual(expect.arrayContaining(["for-you-rail", "for-you-swipes", "taste-signals"]));
  });

  it("removes the category with no name by its empty string, not everything", async () => {
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Remove Events with no category" }));
    expect(rpc).toHaveBeenCalledWith("forget_taste_signal", { p_category: "" });
  });

  it("clears all, then says nothing is learned and puts focus on the heading", async () => {
    show();
    const clear = await screen.findByRole("button", { name: "Clear all" });
    state.signals = { data: [], error: null };
    await userEvent.click(clear);
    expect(rpc).toHaveBeenCalledWith("forget_taste_signal", {});
    expect(await screen.findByText(/Nothing learned yet/)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("heading", { name: "What shapes your picks" })).toHaveFocus());
  });

  it("keeps the row and says so when a removal fails", async () => {
    state.forget = { data: null, error: { message: "down" } };
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Remove Music" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That wasn't removed");
    expect(screen.getByText(/^Music:/)).toBeTruthy();
  });

  it("a failed read offers a retry", async () => {
    state.signals = { data: null, error: { code: "500", message: "down" } };
    show();
    expect(await screen.findByText("We couldn't load your signals.")).toBeTruthy();
    state.signals = { data: LEARNED, error: null };
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/^Music:/)).toBeTruthy();
  });

  it("is hidden when the function is not deployed, unless there are picks to show", async () => {
    state.signals = { data: null, error: { code: "PGRST202", message: "not found" } };
    const { container, unmount } = show();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    unmount();
    state.tags = ["free"];
    show();
    await waitFor(() => expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull());
    expect(screen.getByRole("button", { name: "Remove Free" })).toBeTruthy();
    expect(screen.queryByText(/Nothing learned yet/)).toBeNull();
  });

  it("removes a picked chip and keeps tags it does not own", async () => {
    state.tags = ["free", "family", "something-else"];
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Remove Free" }));
    expect(updateInterestTags).toHaveBeenCalledWith(["family", "something-else"]);
  });
});
