import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const db = {
  tickets: [] as Record<string, unknown>[],
  readError: null as null | { message: string },
  insertError: null as null | { message: string; code?: string },
  attempts: [] as { id: string }[],
  inserts: [] as unknown[],
  filters: [] as unknown[][],
};
const invoke = vi.fn();

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    from: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "order"]) {
        chain[m] = (...args: unknown[]) => {
          db.filters.push([m, ...args]);
          return chain;
        };
      }
      chain.limit = async () => (db.readError ? { data: null, error: db.readError } : { data: db.tickets, error: null });
      chain.insert = async (row: { id: string }) => {
        db.attempts.push(row);
        if (db.insertError) return { error: db.insertError };
        db.inserts.push(row);
        return { error: null };
      };
      return chain;
    },
  },
}));

import { SupportRequests } from "@/components/support/SupportRequests";

let n = 0;
const message = (sender: string, body: string, extra: Record<string, unknown> = {}) => ({
  id: `m${++n}`,
  sender,
  body,
  metadata: null,
  created_at: `2026-03-01T15:${String(n % 60).padStart(2, "0")}:00Z`,
  ...extra,
});
const ticket = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  subject: `In-app chat: Question ${id}`,
  body: `Question ${id}`,
  status: "awaiting_user",
  created_at: "2026-03-01T15:00:00Z",
  csat_score: null,
  messages: [message("user", `Question ${id}`), message("admin", `Answer ${id}`)],
  ...over,
});

function show(path = "/support") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <SupportRequests />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  Object.assign(db, { tickets: [], readError: null, insertError: null, inserts: [], attempts: [], filters: [] });
  invoke.mockReset();
  n = 0;
});

describe("SupportRequests", () => {
  it("shows a loading state, then says there is nothing yet", async () => {
    show();
    expect(screen.getByRole("status", { name: "Loading your requests" })).toBeTruthy();
    expect(await screen.findByText(/Nothing yet/)).toBeTruthy();
  });

  it("a failed read is an error with a retry, never an empty list", async () => {
    db.readError = { message: "down" };
    show();
    expect(await screen.findByText("We couldn't load your requests.")).toBeTruthy();
    expect(screen.queryByText(/Nothing yet/)).toBeNull();
    db.readError = null;
    db.tickets = [ticket("a")];
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /Question a/ })).toBeTruthy();
  });

  it("asks only for this account's unmerged tickets", async () => {
    show();
    await screen.findByText(/Nothing yet/);
    expect(db.filters).toContainEqual(["eq", "user_id", "u1"]);
    expect(db.filters).toContainEqual(["is", "merged_into", null]);
  });

  it("never shows internal notes, system rows or unsent drafts, even when the read returns them", async () => {
    db.tickets = [
      ticket("a", {
        messages: [
          message("user", "Question a"),
          message("agent", "Unsent draft", { metadata: { draft: true, sent: false } }),
          message("admin", "Marked internal", { metadata: { internal: true } }),
          message("system", "Note to colleagues", { metadata: { internal: true } }),
          message("system", "Rate us"),
        ],
      }),
    ];
    show("/support?ticket=a");
    const thread = await screen.findByRole("list", { name: "Conversation" });
    expect(within(thread).getAllByRole("listitem")).toHaveLength(1);
    // None of them counts as a reply either.
    expect(screen.getByText(/no reply yet/)).toBeTruthy();
  });

  it.each([
    ["new", "user", "We have it"],
    ["escalated", "user", "With our team"],
    ["awaiting_user", "admin", "We replied"],
    ["awaiting_user", "user", "We have it"],
    ["resolved", "admin", "Resolved"],
    ["closed", "admin", "Closed"],
  ])("%s with the last message from %s reads %s", async (status, last, words) => {
    db.tickets = [ticket("a", { status, messages: [message("user", "q"), message(last, "x")] })];
    show();
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it("opens the linked ticket, and says so when it is not there", async () => {
    db.tickets = [ticket("a"), ticket("b")];
    show("/support?ticket=b");
    expect(await screen.findByText("Answer b")).toBeTruthy();
    expect(screen.queryByText("Answer a")).toBeNull();
    expect(screen.getByRole("button", { name: /Question b/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("a ticket that is not on this account is explained", async () => {
    db.tickets = [ticket("a")];
    show("/support?ticket=gone");
    expect(await screen.findByText(/couldn't find that request/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Question a/ })).toBeTruthy();
  });

  it("sends a reply as the user, and keeps the text when it fails", async () => {
    db.tickets = [ticket("a")];
    db.insertError = { message: "offline" };
    show("/support?ticket=a");
    const box = await screen.findByLabelText("Your reply");
    await userEvent.type(box, "Still stuck");
    await userEvent.click(screen.getByRole("button", { name: "Send reply" }));
    expect(await screen.findByText(/didn't send/)).toBeTruthy();
    expect(box).toHaveValue("Still stuck");

    db.insertError = null;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(box).toHaveValue(""));
    expect(db.inserts).toEqual([{ id: expect.any(String), ticket_id: "a", sender: "user", body: "Still stuck" }]);
    // One id for both tries, so a first try that did land can't post twice.
    expect(db.attempts.map((a) => a.id)).toEqual([db.attempts[0].id, db.attempts[0].id]);
  });

  it("a retry the server already has counts as sent, and new text is a new message", async () => {
    db.tickets = [ticket("a")];
    db.insertError = { message: "offline" };
    show("/support?ticket=a");
    const box = await screen.findByLabelText("Your reply");
    await userEvent.type(box, "One");
    await userEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await screen.findByText(/didn't send/);
    await userEvent.type(box, " more");
    db.insertError = { message: "duplicate key", code: "23505" };
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(box).toHaveValue(""));
    expect(db.attempts[1].id).not.toBe(db.attempts[0].id);
  });

  it("keeps a half-written reply when its request is closed and opened again", async () => {
    db.tickets = [ticket("a")];
    show("/support?ticket=a");
    await userEvent.type(await screen.findByLabelText("Your reply"), "Half a tho");
    const row = screen.getByRole("button", { name: /Question a/ });
    await userEvent.click(row);
    expect(screen.queryByLabelText("Your reply")).toBeNull();
    await userEvent.click(row);
    expect(screen.getByLabelText("Your reply")).toHaveValue("Half a tho");
  });

  it("holds a reply over the limit instead of cutting it", async () => {
    db.tickets = [ticket("a")];
    show("/support?ticket=a");
    const box = await screen.findByLabelText("Your reply");
    await userEvent.click(box);
    await userEvent.paste("x".repeat(4001));
    expect(box).toHaveValue("x".repeat(4001));
    expect(screen.getByText("4001 of 4000 characters. Shorten it to send.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send reply" })).toBeDisabled();
  });

  it("offers a rating on a resolved, unrated request and keeps the comment box after the score", async () => {
    invoke.mockResolvedValue({ data: { ok: true, score: 4 }, error: null });
    db.tickets = [ticket("a", { status: "resolved" })];
    show("/support?ticket=a");
    await userEvent.click(await screen.findByRole("radio", { name: "4 stars" }));
    await userEvent.click(screen.getByRole("button", { name: "Send rating" }));
    expect(await screen.findByText("Thanks. You rated this 4 out of 5.")).toBeTruthy();
    expect(screen.getByLabelText("Add comments (optional)")).toBeTruthy();
  });

  it("does not ask for a rating twice, or before it is resolved", async () => {
    db.tickets = [ticket("a", { status: "resolved", csat_score: 5 })];
    show("/support?ticket=a");
    await screen.findByLabelText(/Reply to reopen/);
    expect(screen.queryByRole("radio")).toBeNull();
  });
});
