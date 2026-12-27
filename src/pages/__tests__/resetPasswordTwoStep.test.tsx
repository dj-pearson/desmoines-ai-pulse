import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

/**
 * GoTrue refuses a new password from an aal1 session when the account has a
 * second factor (insufficient_aal). The reset page went straight to the form,
 * so someone with two-step on who forgot their password got a generic failure
 * and no way on.
 */
const updatePassword = vi.fn();
const logout = vi.fn(async () => undefined);
const toast = vi.fn();
let auth: Record<string, unknown>;

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signOut: vi.fn(async () => ({ error: null })) } },
}));
vi.mock("@/components/auth/MFAVerificationDialog", () => ({
  MFAVerificationDialog: (p: { open: boolean; onSuccess: () => void; onCancel: () => void }) =>
    p.open ? (
      <div role="dialog">
        <button onClick={p.onSuccess}>right code</button>
        <button onClick={p.onCancel}>cancel</button>
      </div>
    ) : null,
}));

import ResetPassword from "@/pages/ResetPassword";

const tree = () => (
  <MemoryRouter initialEntries={["/auth/reset-password"]}>
    <ResetPassword />
  </MemoryRouter>
);
const OWES = { isAuthenticated: false, requiresMFA: true, isPasswordRecovery: true };
const SIGNED_IN = { isAuthenticated: true, requiresMFA: false, isPasswordRecovery: true };
const SIGNED_OUT = { isAuthenticated: false, requiresMFA: false, isPasswordRecovery: false };
const state = (s: object) => ({
  isLoading: false, mfaFactorId: null, updatePassword, logout, resetPassword: vi.fn(), ...s,
});

beforeEach(() => vi.clearAllMocks());

describe("ResetPassword with two-step sign-in on", () => {
  it("asks for the code before the form, then shows the form", async () => {
    auth = state(OWES);
    const view = render(tree());
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.queryByText(/expired|Send again/)).toBeNull();

    await userEvent.click(screen.getByText("right code"));
    expect(screen.queryByRole("dialog")).toBeNull();
    auth = state(SIGNED_IN);
    view.rerender(tree());
    expect(screen.getByLabelText("New password")).toBeTruthy();
  });

  it("cancelling signs out and says the password did not change, not that the link expired", async () => {
    auth = state(OWES);
    const view = render(tree());
    await userEvent.click(screen.getByText("cancel"));
    expect(logout).toHaveBeenCalledOnce();
    auth = state(SIGNED_OUT);
    await act(async () => view.rerender(tree()));
    expect(screen.getByRole("heading", { name: "Your password hasn't changed" })).toBeTruthy();
    expect(screen.queryByText(/expired/)).toBeNull();
    expect(screen.getByRole("link", { name: "I lost my authenticator" }).getAttribute("href")).toBe("/support");
  });

  it("without a factor there is no code step", () => {
    auth = state(SIGNED_IN);
    render(tree());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("New password")).toBeTruthy();
  });

  it("names the two-step code when the server refuses for it", async () => {
    updatePassword.mockResolvedValue({ success: false, error: "AAL2 session is required", errorCode: "insufficient_aal" });
    auth = state(SIGNED_IN);
    render(tree());
    await userEvent.type(screen.getByLabelText("New password"), "Corn-Dog-2041!");
    await userEvent.type(screen.getByLabelText("Confirm new password"), "Corn-Dog-2041!");
    await userEvent.click(screen.getByRole("button", { name: "Update password" }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0][0].title).toBe("Enter your two-step code first");
  });
});
