import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { TICKETING_HOSTS, TICKET_AFFILIATE_DISCLOSURE } from "@/lib/eventSchema";

/**
 * The iOS detail screen's link button is a port of eventOutboundLink. A host
 * added here and not there would say "Get tickets" on one and "Event listing"
 * on the other, and the affiliate sentence is a disclosure, so it is the same.
 */
const src = readFileSync("ios/DesMoinesInsider/Models/EventOutboundLink.swift", "utf8");

describe("iOS event link matches the web", () => {
  it("knows the same ticketing hosts", () => {
    const block = src.match(/static let ticketingHosts = \[([\s\S]*?)\n {4}\]/);
    expect(block).not.toBeNull();
    const hosts = [...block![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(hosts).toEqual([...TICKETING_HOSTS]);
  });

  it("discloses an affiliate link in the same words", () => {
    expect(src).toContain(`"${TICKET_AFFILIATE_DISCLOSURE}"`);
  });
});
