import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { TICKETING_HOSTS, TICKET_AFFILIATE_DISCLOSURE } from "@/lib/eventSchema";

/** The Android half of iosEventDetailParity.test.ts, for the same reasons. */
const src = readFileSync("android/app/src/main/java/com/desmoines/aipulse/util/EventOutboundLink.kt", "utf8");

describe("Android event link matches the web", () => {
  it("knows the same ticketing hosts", () => {
    const block = src.match(/val TICKETING_HOSTS = listOf\(([\s\S]*?)\n {8}\)/);
    expect(block).not.toBeNull();
    const hosts = [...block![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(hosts).toEqual([...TICKETING_HOSTS]);
  });

  it("discloses an affiliate link in the same words", () => {
    expect(src).toContain(`"${TICKET_AFFILIATE_DISCLOSURE}"`);
  });
});
