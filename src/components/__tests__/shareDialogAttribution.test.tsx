import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

/**
 * WEB-SHARE-001 through the rendered dialog: each platform button, copy-link
 * and the native share sheet send the tagged url with their own utm_medium,
 * a signed-in sharer's code rides along as ref, and every share is tracked.
 */
const referral = vi.hoisted(() => ({ code: null as string | null }));
vi.mock("@/hooks/useShareReferralCode", () => ({
  useShareReferralCode: () => referral.code,
}));
const trackSocialShare = vi.fn();
vi.mock("@/lib/analytics-tracker", () => ({
  trackSocialShare: (...args: unknown[]) => trackSocialShare(...args),
}));

const { default: ShareDialog } = await import("@/components/ShareDialog");

const PAGE = "https://x.test/restaurants/pho?tab=menu#hours";
const writeText = vi.fn<(text: string) => Promise<void>>();
const nativeShare = vi.fn<(data: ShareData) => Promise<void>>();

beforeEach(() => {
  referral.code = null;
  trackSocialShare.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  nativeShare.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  Object.defineProperty(navigator, "share", { value: nativeShare, configurable: true, writable: true });
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  Object.defineProperty(navigator, "share", { value: undefined, configurable: true, writable: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function open() {
  render(
    <ShareDialog title="Pho Place" description="Soup" url={PAGE} campaign="restaurant" itemId="r-1" />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Share Pho Place" }));
  await screen.findByRole("dialog");
}

describe("ShareDialog attribution", () => {
  it("a platform button opens a tagged link and tracks the platform with kind and id", async () => {
    referral.code = "ABCD2345";
    const windowOpen = vi.spyOn(window, "open").mockReturnValue(null);
    await open();

    fireEvent.click(screen.getByRole("button", { name: /Facebook/ }));
    vi.advanceTimersByTime(200);

    expect(windowOpen).toHaveBeenCalledTimes(1);
    const shared = new URL(new URL(String(windowOpen.mock.calls[0][0])).searchParams.get("u")!);
    expect(shared.searchParams.get("utm_source")).toBe("share");
    expect(shared.searchParams.get("utm_medium")).toBe("facebook");
    expect(shared.searchParams.get("utm_campaign")).toBe("restaurant");
    expect(shared.searchParams.get("ref")).toBe("ABCD2345");
    expect(shared.searchParams.get("tab")).toBe("menu");
    expect(shared.hash).toBe("#hours");
    expect(trackSocialShare).toHaveBeenCalledWith("facebook", { kind: "restaurant", id: "r-1" });
  });

  it("copy-link copies the tagged url with medium copy, and no ref when signed out", async () => {
    await open();
    // The visible field keeps the plain url.
    expect(screen.getByRole("textbox", { name: "Share Link" })).toHaveValue(PAGE);

    fireEvent.click(screen.getByRole("button", { name: "Copy link to clipboard" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

    const copied = new URL(writeText.mock.calls[0][0]);
    expect(copied.searchParams.get("utm_medium")).toBe("copy");
    expect(copied.searchParams.get("utm_campaign")).toBe("restaurant");
    expect(copied.searchParams.has("ref")).toBe(false);
    expect(trackSocialShare).toHaveBeenCalledWith("copy", { kind: "restaurant", id: "r-1" });
  });

  it("native share sends the tagged url with medium native", async () => {
    referral.code = "ABCD2345";
    await open();

    fireEvent.click(screen.getByRole("button", { name: /More Share Options/ }));
    await waitFor(() => expect(nativeShare).toHaveBeenCalledTimes(1));

    const shared = new URL(nativeShare.mock.calls[0][0].url!);
    expect(shared.searchParams.get("utm_medium")).toBe("native");
    expect(shared.searchParams.get("ref")).toBe("ABCD2345");
    await waitFor(() => expect(trackSocialShare).toHaveBeenCalledWith("native", { kind: "restaurant", id: "r-1" }));
  });

  it("defaults the campaign to kind", async () => {
    const windowOpen = vi.spyOn(window, "open").mockReturnValue(null);
    render(<ShareDialog kind="article" title="Best Patios" description="d" url="https://x.test/a" />);
    fireEvent.click(screen.getByRole("button", { name: "Share article: Best Patios" }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: /LinkedIn/ }));
    vi.advanceTimersByTime(200);

    const shared = new URL(new URL(String(windowOpen.mock.calls[0][0])).searchParams.get("url")!);
    expect(shared.searchParams.get("utm_campaign")).toBe("article");
    expect(shared.searchParams.get("utm_medium")).toBe("linkedin");
    expect(trackSocialShare).toHaveBeenCalledWith("linkedin", { kind: "article", id: undefined });
  });
});
