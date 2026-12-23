import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * WEB-BE-088: the admin review screen for restaurant_candidates. The RPCs
 * themselves run against Postgres in
 * supabase/functions/_tests/restaurant-discovery.test.ts.
 */
type Result = { data: unknown; error: { code?: string; message: string } | null; count?: number };
const h = vi.hoisted(() => ({
  read: vi.fn(),
  rpc: vi.fn(),
  invoke: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/integrations/supabase/client", () => {
  const query = (table: string) => {
    const filters: [string, unknown][] = [];
    const q = {
      select: () => q,
      order: () => q,
      eq: (c: string, v: unknown) => (filters.push([c, v]), q),
      in: (c: string, v: unknown) => (filters.push([c, v]), q),
      limit: (n: number) => (filters.push(["limit", n]), q),
      then: (ok: (r: unknown) => unknown, no: (e: unknown) => unknown) =>
        Promise.resolve(h.read(table, filters)).then(ok, no),
    };
    return q;
  };
  return { supabase: { from: query, rpc: h.rpc, functions: { invoke: h.invoke } } };
});
vi.mock("@/lib/toast", () => ({ toast: h.toast }));

import { RestaurantCandidateQueue } from "@/components/admin/RestaurantCandidateQueue";

const candidate = (n: number, over: Record<string, unknown> = {}) => ({
  id: `c${n}`,
  google_place_id: `place-${n}`,
  name: `Cafe ${n}`,
  formatted_address: `${n} Main St, Ankeny, IA 50023, USA`,
  primary_type: "mexican_restaurant",
  same_name_restaurant_ids: [],
  created_at: "2026-01-01T00:00:00Z",
  ...over,
});

let pending: ReturnType<typeof candidate>[];
let rejected: ReturnType<typeof candidate>[];
let listings: Record<string, unknown>[];
let candidateError: Result["error"];

beforeEach(() => {
  vi.clearAllMocks();
  candidateError = null;
  listings = [];
  rejected = [];
  h.read.mockImplementation((table: string, filters: [string, unknown][]): Result => {
    if (table === "restaurant_candidates") {
      const limit = filters.find(([c]) => c === "limit")![1] as number;
      const rows = filters.some(([, v]) => v === "rejected") ? rejected : pending;
      return { data: candidateError ? null : rows.slice(0, limit), error: candidateError, count: rows.length };
    }
    const [column, values] = filters[0] as [string, string[]];
    return { data: listings.filter((l) => values.includes(l[column] as string)), error: null };
  });
  // Both RPCs take the row out of the pending list, as the database does.
  h.rpc.mockImplementation(async (fn: string, args: { p_candidate_id: string }) => {
    pending = pending.filter((c) => c.id !== args.p_candidate_id);
    return fn === "approve_restaurant_candidate"
      ? { data: { outcome: "added", restaurant_id: `r-${args.p_candidate_id}` }, error: null }
      : { data: { rejected: true }, error: null };
  });
  h.invoke.mockResolvedValue({ data: { success: true, updated: 1, errors: 0 }, error: null });
});

const renderQueue = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RestaurantCandidateQueue />
    </QueryClientProvider>,
  );
const approve = async (name: string) => {
  const button = await screen.findByRole("button", { name: `Approve ${name}` });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole("listitem", { name })).toBeNull());
};

describe("RestaurantCandidateQueue", () => {
  it("approves one candidate, enriches that listing only, and leaves the rest", async () => {
    pending = [candidate(1), candidate(2)];
    renderQueue();
    await approve("Cafe 1");

    expect(h.rpc.mock.calls).toEqual([["approve_restaurant_candidate", { p_candidate_id: "c1" }]]);
    expect(h.invoke.mock.calls).toEqual([
      ["bulk-update-restaurants", { body: { restaurantIds: ["r-c1"], batchSize: 1 } }],
    ]);
    expect(screen.getByRole("listitem", { name: "Cafe 2" })).toBeTruthy();
    expect(screen.queryByText(/no Google details yet/)).toBeNull();
  });

  it("does not pay for enrichment when the place already had a listing", async () => {
    pending = [candidate(1)];
    listings = [{ id: "r9", name: "Cafe One", slug: "cafe-one", location: "1 Main St", google_place_id: "place-1" }];
    h.rpc.mockImplementation(async () => {
      pending = [];
      return { data: { outcome: "already_listed", restaurant_id: "r9" }, error: null };
    });
    renderQueue();
    expect((await screen.findByRole("link", { name: "Cafe One" })).getAttribute("href")).toBe("/restaurants/cafe-one");
    await approve("Cafe 1");
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.toast.success).toHaveBeenCalledWith("Cafe 1 was already listed. Nothing was added.");
  });

  it("keeps listings a refused enrichment call left behind and sends them with the next one", async () => {
    pending = [candidate(1), candidate(2)];
    h.invoke.mockResolvedValueOnce({ data: null, error: { message: "non-2xx", context: { status: 429 } } });
    renderQueue();
    await approve("Cafe 1");
    expect(await screen.findByText(/1 approved listing has no Google\s+details yet: the limit is five runs/)).toBeTruthy();

    await approve("Cafe 2");
    await waitFor(() => expect(h.invoke).toHaveBeenCalledTimes(2));
    expect(h.invoke.mock.calls[1][1].body.restaurantIds).toEqual(["r-c1", "r-c2"]);
    await waitFor(() => expect(screen.queryByText(/no Google\s+details yet/)).toBeNull());
  });

  it("rejects with the chosen reason and says what the reason blocks", async () => {
    pending = [candidate(1)];
    renderQueue();
    fireEvent.click(await screen.findByRole("button", { name: "Reject Cafe 1" }));
    const form = screen.getByRole("form", { name: "Reject Cafe 1" });
    expect(within(form).getByText(/every other place named exactly "Cafe 1"/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Reason"), { target: { value: "out_of_scope" } });
    expect(within(form).getByText(/this location only/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Note (optional)"), { target: { value: "  Ames  " } });
    fireEvent.click(within(form).getByRole("button", { name: "Reject and block" }));

    expect(await screen.findByText(/Nothing to review/)).toBeTruthy();
    expect(h.rpc.mock.calls).toEqual([
      ["reject_restaurant_candidate", { p_candidate_id: "c1", p_reason_category: "out_of_scope", p_note: "Ames" }],
    ]);
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it("lists rejected places only when asked, and undo puts one back in the queue", async () => {
    pending = [];
    rejected = [candidate(3), candidate(4)];
    h.rpc.mockImplementation(async (_fn: string, args: { p_candidate_id: string }) => {
      pending = rejected.filter((c) => c.id === args.p_candidate_id);
      rejected = rejected.filter((c) => c.id !== args.p_candidate_id);
      return { data: { still_blocked: true }, error: null };
    });
    renderQueue();
    await screen.findByText(/Nothing to review/);
    expect(h.read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show rejected places" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo rejecting Cafe 3" }));

    expect(await screen.findByRole("button", { name: "Approve Cafe 3" })).toBeTruthy();
    expect(h.rpc.mock.calls).toEqual([["undo_restaurant_candidate_rejection", { p_candidate_id: "c3" }]]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo rejecting Cafe 3" })).toBeNull());
    expect(screen.getByRole("button", { name: "Undo rejecting Cafe 4" })).toBeTruthy();
    expect(h.toast.success.mock.calls[0][0]).toMatch(/separate block on it is still/);
  });

  it("shows a same-name listing, and flags one that has no place id as a possible duplicate", async () => {
    pending = [candidate(1, { same_name_restaurant_ids: ["r1", "r2"] })];
    listings = [
      { id: "r1", name: "Cafe 1", slug: "cafe-1", location: "9 Elm St", google_place_id: "other" },
      { id: "r2", name: "Cafe 1", slug: "cafe-1-2", location: null, google_place_id: null },
    ];
    renderQueue();
    expect((await screen.findByText("Same name:")).parentElement?.textContent).toContain("9 Elm St");
    expect(screen.getByText("Possible duplicate:").parentElement?.textContent).toContain("isn't linked to Google");
  });

  it("says a missing table is missing, never that the queue is empty", async () => {
    pending = [];
    candidateError = { code: "PGRST205", message: "Could not find the table" };
    renderQueue();
    expect((await screen.findByRole("alert")).textContent).toContain("migration has not been applied yet");
    expect(screen.queryByText(/Nothing to review/)).toBeNull();
  });

  it("states the size of the whole queue and loads more of it", async () => {
    pending = Array.from({ length: 70 }, (_, i) => candidate(i));
    renderQueue();
    expect(await screen.findByText(/Showing 50 of 70 waiting/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show 20 more" }));
    expect(await screen.findByText(/Showing 70 of 70 waiting/)).toBeTruthy();
  });
});
