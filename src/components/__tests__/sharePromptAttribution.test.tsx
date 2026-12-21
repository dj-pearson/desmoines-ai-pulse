import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * WEB-SHARE-010 x WEB-SHARE-001: a share started from the prompt is recorded
 * with the item's id, the same as one started from the page's Share button.
 */
vi.mock("@/hooks/useShareReferralCode", () => ({ useShareReferralCode: () => null }));
const trackSocialShare = vi.fn();
vi.mock("@/lib/analytics-tracker", () => ({
  trackSocialShare: (...args: unknown[]) => trackSocialShare(...args),
}));

const { SharePrompt, SHARE_PROMPT_TEXT } = await import("@/components/SharePrompt");
const { storage } = await import("@/lib/safeStorage");
const { SHARE_PROMPT_STORAGE_KEY, requestSharePrompt, resetSharePromptBusForTests } = await import(
  "@/lib/sharePrompt"
);

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  storage.remove(SHARE_PROMPT_STORAGE_KEY);
  resetSharePromptBusForTests();
  trackSocialShare.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

async function copyFromPrompt(itemId?: string) {
  render(
    <SharePrompt
      itemKey="event:e-42"
      share={{ title: "Jazz Night", description: "Live jazz", url: "https://x.test/events/jazz", itemId }}
    />,
  );
  act(() => requestSharePrompt("event:e-42"));
  fireEvent.click(screen.getByRole("button", { name: SHARE_PROMPT_TEXT }));
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Copy link to clipboard" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
}

describe("SharePrompt attribution", () => {
  it("records the share with the item's id", async () => {
    await copyFromPrompt("e-42");
    expect(trackSocialShare).toHaveBeenCalledWith("copy", { kind: "event", id: "e-42" });
  });

  it("records no id when none is passed (counter-check that the id comes from the prop)", async () => {
    await copyFromPrompt(undefined);
    expect(trackSocialShare).toHaveBeenCalledWith("copy", { kind: "event", id: undefined });
  });
});
