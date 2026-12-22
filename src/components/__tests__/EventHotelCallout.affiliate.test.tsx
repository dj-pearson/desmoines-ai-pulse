import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import EventHotelCallout from "@/components/EventHotelCallout";

const { useEventHotels } = vi.hoisted(() => ({ useEventHotels: vi.fn() }));
vi.mock("@/hooks/useHotels", () => ({ useEventHotels, useHotelPins: vi.fn() }));

const PAGE = "https://www.hyatt.com/hyatt-place/en-US/dsmzd-hyatt-place-des-moines-downtown";
const TRACKED = `https://hyatt.jewn.net/c/1/2/3?subId1=stay&u=${encodeURIComponent(PAGE)}`;

function show(affiliate_url: string | null) {
  useEventHotels.mockReturnValue({
    isLoading: false,
    hotels: [{ id: "h1", slug: "h1", name: "Fixture Place", website: PAGE, affiliate_url }],
  });
  render(<EventHotelCallout eventId="e1" />, { wrapper: MemoryRouter });
}

describe("EventHotelCallout booking link (WEB-FEAT-021)", () => {
  beforeEach(() => useEventHotels.mockReset());

  it("opens the tracked link, marked sponsored, with a note in the same card", () => {
    show(TRACKED);
    const link = screen.getByRole("link", { name: /^Book on hyatt\.com/ });
    expect(link).toHaveAttribute("href", TRACKED);
    expect(link).toHaveAttribute("rel", expect.stringContaining("sponsored"));
    expect(link.parentElement).toHaveTextContent("Affiliate link");
  });

  it("opens the hotel's own site with no note when there is no tracked link", () => {
    show(null);
    const link = screen.getByRole("link", { name: /^Hotel website/ });
    expect(link).toHaveAttribute("href", PAGE);
    expect(link.getAttribute("rel")).not.toContain("sponsored");
    expect(screen.queryByText("Affiliate link")).toBeNull();
  });
});
