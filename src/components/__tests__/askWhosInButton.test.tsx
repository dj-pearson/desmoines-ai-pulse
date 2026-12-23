/**
 * WEB-SHARE-006: "Ask who's in" creates a poll, then opens the share dialog
 * on the /in/:code link. Signed out it renders nothing; a second click reuses
 * the poll instead of starting another.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
const toastError = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/contexts/AuthContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/AuthContext")>()),
  useOptionalAuthState: () => (auth.user ? { user: auth.user } : undefined),
}));
vi.mock("@/hooks/useShareReferralCode", () => ({ useShareReferralCode: () => null }));
vi.mock("@/lib/analytics-tracker", () => ({ trackSocialShare: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() } }));
vi.mock("@/lib/errorHandler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/errorHandler")>()),
  captureHandledError: vi.fn(),
}));

import { AskWhosInButton } from "@/components/AskWhosInButton";
import { askWhosInErrorMessage } from "@/lib/sharePollView";
import { SharePollError } from "@/hooks/useSharePoll";

function renderButton() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <AskWhosInButton targetType="event" targetId="e-1" title="Jazz in July" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  rpc.mockReset();
  toastError.mockReset();
  auth.user = null;
});

describe("AskWhosInButton", () => {
  it("renders nothing for a signed-out visitor", () => {
    const { container } = renderButton();
    expect(container.innerHTML).toBe("");
  });

  it("creates a poll and opens the share dialog on its /in/:code link", async () => {
    auth.user = { id: "u-1" };
    rpc.mockResolvedValue({ data: "ab12cd34ef56", error: null });
    const user = userEvent.setup();
    renderButton();

    const trigger = screen.getByRole("button", { name: "Ask who's in for Jazz in July" });
    // Control: nothing is open before the click.
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(trigger);

    const dialog = await screen.findByRole("dialog");
    expect(rpc).toHaveBeenCalledWith("create_share_poll", {
      p_target_type: "event",
      p_target_id: "e-1",
      p_title: "Jazz in July",
    });
    const field = dialog.querySelector("input") as HTMLInputElement;
    expect(field.value).toBe("https://desmoinesinsider.com/in/ab12cd34ef56");
  });

  it("reuses the same poll on a second click", async () => {
    auth.user = { id: "u-1" };
    rpc.mockResolvedValue({ data: "ab12cd34ef56", error: null });
    const user = userEvent.setup();
    renderButton();

    await user.click(screen.getByRole("button", { name: "Ask who's in for Jazz in July" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Ask who's in for Jazz in July" }));
    await screen.findByRole("dialog");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("a failed create shows a toast and opens nothing", async () => {
    auth.user = { id: "u-1" };
    rpc.mockResolvedValue({ data: null, error: { message: "share_poll_rate", code: "P0001" } });
    const user = userEvent.setup();
    renderButton();

    await user.click(screen.getByRole("button", { name: "Ask who's in for Jazz in July" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/a lot of polls/)));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("maps each create failure to its own message", () => {
    expect(askWhosInErrorMessage(new SharePollError({ message: "share_poll_auth" }, "create"))).toMatch(/Sign in/);
    expect(askWhosInErrorMessage(new SharePollError({ message: "x", code: "PGRST202" }, "create"))).toMatch(/aren't available/);
    expect(askWhosInErrorMessage(new Error("network"))).toMatch(/Try again/);
  });
});
