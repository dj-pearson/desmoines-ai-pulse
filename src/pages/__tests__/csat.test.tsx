import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const invoke = vi.fn();
const auth = { user: { id: "u1" } as { id: string } | null, isLoading: false };
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("@/components/SEOHead", () => ({ default: () => null }));
vi.mock("@/lib/errorHandler", () => ({ handleError: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));

import Csat from "@/pages/Csat";

const Where = () => <p data-testid="where">{useLocation().search}</p>;
const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/csat" element={<Csat />} />
        <Route path="/auth" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
const failed = (status: number) => ({
  data: null,
  error: Object.assign(new Error("non-2xx"), { context: { status, json: async () => ({ error: "Your rating was not saved. Please try again." }) } }),
});

beforeEach(() => {
  invoke.mockReset();
  auth.user = { id: "u1" };
  auth.isLoading = false;
});

describe("/csat", () => {
  it("sends a signed-out visitor to sign in, with the whole link to come back to", () => {
    auth.user = null;
    open("/csat?ticket=t1&score=4");
    const redirect = new URLSearchParams(screen.getByTestId("where").textContent ?? "").get("redirect");
    expect(redirect).toBe("/csat?ticket=t1&score=4");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("waits for the session before it decides", () => {
    auth.user = null;
    auth.isLoading = true;
    open("/csat?ticket=t1&score=4");
    expect(screen.queryByTestId("where")).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("records a tapped score once and leaves the comment box open", async () => {
    invoke.mockResolvedValueOnce({ data: { ok: true }, error: null });
    open("/csat?ticket=t1&score=4");
    expect(await screen.findByText("Thanks. You rated this 4 out of 5.")).toBeTruthy();
    expect(invoke).toHaveBeenCalledTimes(1);

    invoke.mockResolvedValueOnce({ data: { ok: true, alreadyRated: true, commentSaved: true }, error: null });
    await userEvent.type(screen.getByLabelText("Add a comment (optional)"), "Quick answer");
    await userEvent.click(screen.getByRole("button", { name: "Send comment" }));
    expect(await screen.findByText(/your rating and your comment/)).toBeTruthy();
    expect(invoke.mock.calls[1][1].body).toEqual({ ticketId: "t1", score: 4, comment: "Quick answer" });
  });

  it("says when a comment was not added because there already is one", async () => {
    invoke.mockResolvedValue({ data: { ok: true, alreadyRated: true, commentSaved: false }, error: null });
    open("/csat?ticket=t1&score=4");
    await userEvent.type(await screen.findByLabelText("Add a comment (optional)"), "Again");
    await userEvent.click(screen.getByRole("button", { name: "Send comment" }));
    expect(await screen.findByText(/wasn't added/)).toBeTruthy();
  });

  it("shows a failure on the page and retries it", async () => {
    invoke.mockResolvedValueOnce(failed(500)).mockResolvedValueOnce({ data: { ok: true }, error: null });
    open("/csat?ticket=t1&score=2");
    expect(await screen.findByRole("alert")).toHaveTextContent("Your rating was not saved");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByText("Thanks. You rated this 2 out of 5.")).toBeTruthy();
  });

  it("explains a request that belongs to another account", async () => {
    invoke.mockResolvedValue(failed(403));
    open("/csat?ticket=t1&score=5");
    expect(await screen.findByRole("alert")).toHaveTextContent("different account");
  });
});
