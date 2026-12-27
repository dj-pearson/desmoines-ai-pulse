import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mutateAsync = vi.fn();
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin" } }) }));
vi.mock("@/hooks/useSupportConsole", () => ({
  useConsoleTickets: () => ({ data: [{ id: "t1", subject: "Help", body: "q", status: "escalated" }] }),
  useTicketThread: () => ({ data: { ticket: { id: "t1", subject: "Help", status: "escalated" }, messages: [], context: {} } }),
  useCannedResponses: () => ({ data: [] }),
  useSuggestReply: () => ({ isPending: false }),
  useConsoleAction: () => ({ mutateAsync, isPending: false }),
}));

const { default: SupportConsole } = await import("@/components/admin/SupportConsole");

async function sendReply() {
  render(<SupportConsole />);
  await userEvent.click(screen.getByRole("button", { name: /Help/ }));
  const box = screen.getByLabelText("Reply to user");
  await userEvent.type(box, "Here you go");
  await userEvent.click(screen.getByRole("button", { name: "Send reply" }));
  await waitFor(() => expect(toast.success.mock.calls.length + toast.error.mock.calls.length).toBeGreaterThan(0));
  return box;
}

beforeEach(() => vi.clearAllMocks());

describe("support console reply", () => {
  it("says sent only when the person was emailed", async () => {
    mutateAsync.mockResolvedValue({ ok: true, emailed: true });
    expect(await sendReply()).toHaveValue("");
    expect(toast.success).toHaveBeenCalledWith("Reply sent.");
  });

  it("says why the email did not go", async () => {
    mutateAsync.mockResolvedValue({ ok: true, emailed: false, emailError: "no email address on this ticket" });
    expect(await sendReply()).toHaveValue("");
    expect(toast.error).toHaveBeenCalledWith("Reply saved, but the email did not send: no email address on this ticket");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the draft when the save failed", async () => {
    mutateAsync.mockRejectedValue(new Error("The reply was not saved: down"));
    expect(await sendReply()).toHaveValue("Here you go");
    expect(toast.success).not.toHaveBeenCalled();
  });
});
