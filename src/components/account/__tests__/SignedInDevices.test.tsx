import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Answer = { data: unknown; error: unknown };
const state: { list: Answer; revoke: Answer } = { list: { data: [], error: null }, revoke: { data: true, error: null } };
const rpc = vi.fn(async (name: string, args?: unknown): Promise<Answer> => {
  if (name === "list_my_sessions") return state.list;
  const id = (args as { p_session_id: string }).p_session_id;
  if (!state.revoke.error) {
    state.list = { data: (state.list.data as { session_id: string }[]).filter((s) => s.session_id !== id), error: null };
  }
  return state.revoke;
});
const toast = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (name: string, args?: unknown) => rpc(name, args) } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));

import { SignedInDevices } from "@/components/account/SignedInDevices";

const now = () => new Date().toISOString();
const SESSIONS = () => [
  {
    session_id: "s1",
    signed_in_at: now(),
    last_active_at: now(),
    user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    is_current: true,
  },
  { session_id: "s2", signed_in_at: "2025-01-05T18:00:00Z", last_active_at: now(), user_agent: "okhttp/4.12.0", is_current: false },
  { session_id: "s3", signed_in_at: "2025-01-05T18:00:00Z", last_active_at: "2025-01-06T18:00:00Z", user_agent: "curl/8.5.0", is_current: false },
];

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SignedInDevices />
    </QueryClientProvider>,
  );

beforeEach(() => {
  rpc.mockClear();
  toast.mockClear();
  Object.assign(state, { list: { data: SESSIONS(), error: null }, revoke: { data: true, error: null } });
});

describe("SignedInDevices", () => {
  it("lists each session in words, with a sign-out on every one but this", async () => {
    show();
    const rows = await screen.findAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("p")?.textContent)).toEqual(["Chrome on Windows", "Android app", "Unknown device"]);
    expect(within(rows[0]).getByText("This device")).toBeInTheDocument();
    expect(within(rows[0]).queryByRole("button")).toBeNull();
    expect(within(rows[1]).getByText("Last active today, signed in on Jan 5, 2025")).toBeInTheDocument();
    expect(within(rows[2]).getByRole("button", { name: /^Sign out Unknown device/ })).toBeInTheDocument();
  });

  it("signs out one session, drops its row and moves focus to the heading", async () => {
    show();
    await userEvent.click(await screen.findByRole("button", { name: /^Sign out Android app/ }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    expect(rpc).toHaveBeenCalledWith("revoke_my_session", { p_session_id: "s2" });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Android app signed out" }));
    expect(screen.getByRole("heading", { name: "Where you're signed in" })).toHaveFocus();
  });

  it("shows five of a long list, and the rest on request", async () => {
    state.list = {
      data: Array.from({ length: 8 }, (_, i) => ({ ...SESSIONS()[1], session_id: `x${i}`, is_current: i === 0 })),
      error: null,
    };
    show();
    expect(await screen.findAllByRole("listitem")).toHaveLength(5);
    await userEvent.click(screen.getByRole("button", { name: "Show 3 older" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    expect(screen.queryByRole("button", { name: /older/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Where you're signed in" })).toHaveFocus();
  });

  it("keeps the row and says so when the sign-out fails", async () => {
    state.revoke = { data: null, error: { message: "boom" } };
    show();
    await userEvent.click(await screen.findByRole("button", { name: /^Sign out Android app/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("a failed read is an error with a retry, not an empty list", async () => {
    state.list = { data: null, error: { code: "42501", message: "second_step_required" } };
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load your signed-in devices");
    state.list = { data: SESSIONS(), error: null };
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("listitem")).toHaveLength(3);
  });

  it("renders nothing where the function isn't deployed", async () => {
    state.list = { data: null, error: { code: "PGRST202", message: "not found" } };
    const { container } = show();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
