import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const state = { favorited: false, needsUpgrade: false };
const requestSharePrompt = vi.fn();

vi.mock("@/contexts/AuthContext", () => ({
  useAuthFlags: () => ({ isAuthenticated: true }),
}));
vi.mock("@/hooks/useFavorites", () => ({
  useFavorites: () => ({
    isFavorited: () => state.favorited,
    toggleFavorite: () => ({ success: !state.needsUpgrade, needsUpgrade: state.needsUpgrade }),
    isToggling: false,
  }),
}));
vi.mock("@/hooks/useContentFavorites", () => ({
  useContentFavorites: () => ({ isFavorited: () => false, toggleFavorite: () => ({ success: true }), isToggling: false }),
}));
vi.mock("@/lib/paywallStore", () => ({ openPaywall: () => {} }));
vi.mock("@/lib/favoriteAnalytics", () => ({ logFavoriteFunnelEvent: () => {} }));
vi.mock("@/lib/toast", () => ({ toast: Object.assign(() => {}, { success: () => {} }) }));
vi.mock("@/lib/sharePrompt", async (orig) => ({
  ...(await orig<typeof import("@/lib/sharePrompt")>()),
  requestSharePrompt: (key: string) => requestSharePrompt(key),
}));

import { FavoriteButton } from "@/components/FavoriteButton";

/** WEB-SHARE-010: saving an event asks the page's SharePrompt to appear. */
describe("FavoriteButton share prompt request", () => {
  beforeEach(() => {
    state.favorited = false;
    state.needsUpgrade = false;
    requestSharePrompt.mockReset();
  });

  it("requests the prompt when an event is saved", () => {
    render(<FavoriteButton eventId="e1" itemName="Jazz Night" />);
    fireEvent.click(screen.getByRole("button", { name: "Save Jazz Night" }));
    expect(requestSharePrompt).toHaveBeenCalledWith("event:e1");
  });

  it("does not request it when unsaving or when the plan limit stops the save", () => {
    state.favorited = true;
    const { unmount } = render(<FavoriteButton eventId="e1" itemName="Jazz Night" />);
    fireEvent.click(screen.getByRole("button", { name: "Save Jazz Night" }));
    unmount();

    state.favorited = false;
    state.needsUpgrade = true;
    render(<FavoriteButton eventId="e1" itemName="Jazz Night" />);
    fireEvent.click(screen.getByRole("button", { name: "Save Jazz Night" }));
    expect(requestSharePrompt).not.toHaveBeenCalled();
  });
});
