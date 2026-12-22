/**
 * WEB-FEAT-105: SeatGeek partner tagging, the disclosure that has to come with
 * it, and the click row that says whether a link was tagged.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const insert = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => ({ insert: (row: unknown) => insert(table, row) }) },
}));
vi.mock("@/lib/analyticsConsent", () => ({ analyticsGranted: () => true }));

import { EventSourceLink } from "@/components/FavoritesView";
import { eventOutboundLink, eventTicketUrl } from "@/lib/eventSchema";
import { seatgeekPartnerUrl } from "@/lib/seatgeekPartner";

const SG = "https://seatgeek.com/some-show-tickets/123";
const EVENT = { id: "0b6f8f3e-2a51-4c3e-9d8e-6f1c2b3a4d5e", title: "Some Show", price: "$25", source_url: SG };

beforeEach(() => {
  insert.mockReset();
  insert.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("seatgeekPartnerUrl", () => {
  it("adds aid and keeps the rest of the URL", () => {
    expect(seatgeekPartnerUrl(SG, "42")).toBe(`${SG}?aid=42`);
    expect(seatgeekPartnerUrl("https://www.seatgeek.com/x?quantity=2&aid=9#map", "42")).toBe(
      "https://www.seatgeek.com/x?quantity=2&aid=42#map",
    );
  });

  it("tags nothing without an id, or on another host", () => {
    expect(seatgeekPartnerUrl(SG, null)).toBeNull();
    expect(seatgeekPartnerUrl("https://notseatgeek.com/x", "42")).toBeNull();
    expect(seatgeekPartnerUrl("https://seatgeek.com.evil.example/x", "42")).toBeNull();
    expect(seatgeekPartnerUrl("javascript://seatgeek.com/%0aalert(1)", "42")).toBeNull();
  });
});

describe("eventOutboundLink on a SeatGeek event", () => {
  it.each(["", "pub-abc", "42&x=1"])("stays a plain link when the id is %j", (id) => {
    vi.stubEnv("VITE_SEATGEEK_PARTNER_ID", id);
    expect(eventOutboundLink(EVENT)).toMatchObject({ href: SG, sponsored: false, rel: "noopener noreferrer" });
  });

  it("is a sponsored link once the id is set, and the JSON-LD URL stays plain", () => {
    vi.stubEnv("VITE_SEATGEEK_PARTNER_ID", "42");
    expect(eventOutboundLink(EVENT)).toEqual({
      href: `${SG}?aid=42`,
      label: "Get tickets",
      sellsTickets: true,
      sponsored: true,
      rel: "sponsored noopener noreferrer",
    });
    expect(eventTicketUrl(EVENT)).toBe(SG);
  });
});

describe("a rendered event link", () => {
  it.each([
    ["42", true],
    ["", false],
  ])("with partner id %j: disclosure and the recorded click both say tagged=%s", (id, tagged) => {
    vi.stubEnv("VITE_SEATGEEK_PARTNER_ID", id);
    render(<EventSourceLink event={EVENT} />);
    expect(screen.queryAllByText("Affiliate link")).toHaveLength(tagged ? 1 : 0);

    fireEvent.click(screen.getByRole("link"));
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(
      "user_analytics",
      expect.objectContaining({
        event_type: "outbound_click",
        content_id: EVENT.id,
        filters_used: { link_kind: "ticket", tagged, link_host: "seatgeek.com" },
      }),
    );
  });
});
