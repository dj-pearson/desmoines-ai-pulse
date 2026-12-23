import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * WEB-SHARE-007. Shares are recorded server-side and a detail page says
 * "Shared N times" from 5 up. Two things must hold: a small or unknown count
 * shows nothing (a failed read is not a zero), and a failed record never
 * stops the share itself.
 */
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));
const consent = vi.hoisted(() => ({ granted: false }));
vi.mock("@/lib/analyticsConsent", () => ({ analyticsGranted: () => consent.granted }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const {
  shareCountLabel,
  recordShare,
  fetchShareCount,
  getShareClientToken,
  SHARE_COUNT_DISPLAY_MIN,
} = await import("@/lib/shareTracking");
const { ShareCountNote } = await import("@/components/ShareCountNote");
const { resetFirstInteractionForTests } = await import("@/hooks/useFirstInteraction");
const { ShareDialogPanel } = await import("@/components/ShareDialogPanel");

function withClient(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, node);
}

beforeEach(() => {
  rpc.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  consent.granted = false;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("shareCountLabel threshold", () => {
  it("shows nothing below 5 and the count from 5 up", () => {
    expect(SHARE_COUNT_DISPLAY_MIN).toBe(5);
    expect(shareCountLabel(0)).toBeNull();
    expect(shareCountLabel(4)).toBeNull();
    expect(shareCountLabel(5)).toBe("Shared 5 times");
    expect(shareCountLabel(1234)).toBe("Shared 1,234 times");
  });

  it("shows nothing for an unknown count", () => {
    expect(shareCountLabel(undefined)).toBeNull();
    expect(shareCountLabel(null)).toBeNull();
    expect(shareCountLabel(Number.NaN)).toBeNull();
  });
});

describe("recordShare", () => {
  it("sends target, platform and a client token", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await recordShare({ type: "event", id: "e1" }, "whatsapp");
    expect(rpc).toHaveBeenCalledWith("record_share", {
      p_target_type: "event",
      p_target_id: "e1",
      p_platform: "whatsapp",
      p_client_token: expect.any(String),
    });
  });

  it("reuses one token, kept in sessionStorage without consent and localStorage with it", () => {
    const a = getShareClientToken();
    expect(getShareClientToken()).toBe(a);
    expect(window.localStorage.getItem("dmi-share-token")).toBeNull();
    expect(window.sessionStorage.getItem("dmi-share-token")).toBe(a);

    consent.granted = true;
    const b = getShareClientToken();
    expect(window.localStorage.getItem("dmi-share-token")).toBe(b);
  });

  it("resolves without throwing when the RPC errors or rejects", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    await expect(recordShare({ type: "event", id: "e1" }, "copy")).resolves.toBeUndefined();
    rpc.mockRejectedValueOnce(new Error("network"));
    await expect(recordShare({ type: "event", id: "e1" }, "copy")).resolves.toBeUndefined();
  });

  it("records nothing without a target", async () => {
    await recordShare(undefined, "copy");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("fetchShareCount", () => {
  it("throws on an error so a failed read is not a zero", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    await expect(fetchShareCount({ type: "event", id: "e1" })).rejects.toBeTruthy();
    rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(fetchShareCount({ type: "event", id: "e1" })).rejects.toThrow();
  });

  it("returns the number", async () => {
    rpc.mockResolvedValueOnce({ data: 7, error: null });
    await expect(fetchShareCount({ type: "event", id: "e1" })).resolves.toBe(7);
  });
});

describe("ShareCountNote", () => {
  // The count is not part of the first view; each test below interacts first,
  // except the one that checks nothing is read before an interaction.
  beforeEach(() => {
    resetFirstInteractionForTests();
  });

  it("reads nothing until the visitor scrolls, then reads the count", async () => {
    rpc.mockResolvedValue({ data: 5, error: null });
    render(withClient(createElement(ShareCountNote, { target: { type: "event", id: "e9" } })));
    await new Promise((r) => setTimeout(r, 20));
    expect(rpc).not.toHaveBeenCalledWith("get_share_count", expect.anything());
    fireEvent.scroll(window);
    expect(await screen.findByText("Shared 5 times")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("get_share_count", { p_target_type: "event", p_target_id: "e9" });
  });

  it("shows the count at the threshold", async () => {
    rpc.mockResolvedValue({ data: 5, error: null });
    render(withClient(createElement(ShareCountNote, { target: { type: "restaurant", id: "r1" } })));
    fireEvent.keyDown(window, { key: "Tab" });
    expect(await screen.findByText("Shared 5 times")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("get_share_count", { p_target_type: "restaurant", p_target_id: "r1" });
  });

  it("shows nothing below the threshold", async () => {
    rpc.mockResolvedValue({ data: 4, error: null });
    const { container } = render(
      withClient(createElement(ShareCountNote, { target: { type: "event", id: "e1" } })),
    );
    fireEvent.pointerDown(window);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing, not 0, when the read fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "permission denied" } });
    const { container } = render(
      withClient(createElement(ShareCountNote, { target: { type: "attraction", id: "a1" } })),
    );
    fireEvent.scroll(window);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/0/)).toBeNull();
  });
});

describe("ShareDialogPanel records shares without blocking them", () => {
  function renderPanel() {
    const onShare = vi.fn();
    const ref = { current: null };
    render(
      createElement(ShareDialogPanel, {
        open: true,
        onOpenChange: vi.fn(),
        title: "Jazz Night",
        description: "d",
        url: "https://x.test/e",
        kind: "event",
        onShare,
        shareTarget: { type: "event", id: "e1" },
        returnFocusTo: ref,
      }),
    );
    return { onShare };
  }

  it("records the platform and still opens the share window when recording fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    rpc.mockRejectedValue(new Error("network"));
    const { onShare } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /whatsapp/i }));
    expect(rpc).toHaveBeenCalledWith(
      "record_share",
      expect.objectContaining({ p_platform: "whatsapp", p_target_id: "e1" }),
    );
    expect(onShare).toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(open).toHaveBeenCalledWith(expect.stringContaining("wa.me"), "_blank", expect.any(String));
    vi.useRealTimers();
  });

  it("records copy and still copies when recording fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { onShare } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    await waitFor(() => expect(onShare).toHaveBeenCalled());
    // WEB-SHARE-001 tags the copied link with utm params.
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/x\.test\/e\?utm_source=share&utm_medium=copy/));
    expect(rpc).toHaveBeenCalledWith("record_share", expect.objectContaining({ p_platform: "copy" }));
  });
});
